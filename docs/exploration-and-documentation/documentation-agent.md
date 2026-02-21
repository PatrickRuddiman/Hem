# Documentation Agent

The DocumentationAgent uses an LLM via an OpenCode session to generate
documentation files for a single file group. Unlike the ExplorationAgent that
returns structured JSON, the DocumentationAgent writes files directly to disk
via the edit tool.

## What it does

For each file group, the DocumentationAgent:

1. Builds a comprehensive prompt containing exploration findings, cross-group
   context, existing docs for merge, and quality standards.
2. Creates a new OpenCode session with the `hem-doc` agent.
3. Sends the prompt via `promptAndWait()`.
4. The LLM reads source files via tools and writes documentation files directly.
5. The pipeline discovers what was written by scanning the destination directory
   afterward.

## The hem-doc agent

`hem-doc` is a custom OpenCode agent configured at server startup in
`src/orchestrator.ts:219-221`. It is a writing agent with broader permissions
than `hem-explore`:

```text
Agent name:    hem-doc
Permissions:
  edit:                allow   (can create and modify files)
  bash:                READ_ONLY_BASH (cat, head, tail, grep, find, ls, wc, file, tree, du, git status, git diff)
  webfetch:            allow   (can fetch official documentation URLs)
  external_directory:  allow   (can write outside the project root)
```

Key differences from `hem-explore`:
- **Can edit files** (`edit: "allow"`) — this is how it writes documentation.
- **Has external_directory access** — documentation is written to the
    destination directory, which may be outside the OpenCode project root.
- Same bash restrictions (read-only commands only).
- Same webfetch access.

The `external_directory: "allow"` permission is critical because the
documentation destination path (e.g., `./docs/`) is passed as an absolute path
that may resolve outside the directory where the OpenCode server was started.
Without this permission, the edit tool would reject writes to the destination.

## How it knows which files were written

The DocumentationAgent does **not** return a manifest of written files. As noted
in the comment at `documentation-agent.ts:416-418`:

> "The pipeline will scan the destination directory to discover what you wrote."

After the agent completes, the orchestrator uses `fast-glob` to scan the
destination directory for `.md` files. This post-run discovery approach is used
because:

- The agent has full autonomy over file naming, structure, and count.
- Requiring a manifest would add complexity and a point of failure.
- Scanning disk is reliable and catches all files regardless of how they were
    created.

## Exploration findings consumption

The DocumentationAgent consumes exploration findings through the
`GenerationContext` object passed to `buildPrompt()`. The data flow is:

1. `ExplorationAgent.run()` returns `ExplorationFindings` (see
   `exploration-agent.ts:50`).
2. The orchestrator stores findings in the `allFindings` array and resolves
   per-group gates.
3. `DocumentationAgent.buildPrompt()` receives findings via
   `context.groupFindings` (this group's findings) and
   `context.explorationFindings` (all groups' findings).
4. `formatFindings()` at `documentation-agent.ts:113-175` converts the
   structured findings into readable text embedded in the prompt.
5. `summarizeCrossGroupFindings()` at `documentation-agent.ts:181-202` filters
   out the current group and summarizes other groups' findings for cross-group
   context.

### What happens if exploration findings are missing or malformed?

If `context.groupFindings` is `undefined` (exploration failed for this group),
the prompt includes a fallback message at `documentation-agent.ts:331-336`:

> "No exploration findings available for this group. Use tools to read and
> analyze the source files directly."

The DocumentationAgent still runs — it simply has to discover information
independently via tools rather than relying on pre-discovered findings. This
graceful degradation ensures documentation is still generated even when
exploration fails.

## Merge strategy for existing documentation

When the destination directory already contains documentation files, the
DocumentationAgent receives them as merge context in the prompt. The merge
strategy is defined at `documentation-agent.ts:354-375`:

- Existing docs are included with the first 500 characters as a preview.
- The prompt instructs: **"If an existing doc covers the same topic as what
    you're generating, update/enhance it in place rather than creating a
    duplicate."**
- Rules: Preserve accurate existing content; update stale content; add new
    sections.

This merge-in-place approach prevents documentation duplication across runs
while allowing the agent to improve and extend existing content.

## Cross-group context propagation

When multiple groups are documented in parallel, each DocumentationAgent
receives cross-group context via `summarizeCrossGroupFindings()`:

1. The method receives all accumulated `ExplorationFindings[]` at launch time.
2. It filters out the current group's findings (`f.groupId !== currentGroupId`).
3. For each other group, it includes:
    - The group's summary.
    - Integration names discovered in that group.
    - Cross-group dependency IDs.

Because the streaming pipeline launches doc agents as explorations complete,
earlier-launching doc agents may have fewer cross-group findings than later ones.
The `allFindings` array is copied at launch time (`[...allFindings]` at
`orchestrator.ts:723`), so each agent gets a consistent snapshot.

## Prompt structure

The `buildPrompt()` method at `documentation-agent.ts:217-422` constructs
the prompt with these sections in order:

1. **System instructions** — "You are a documentation agent" + write-via-edit-tool instructions.
2. **Destination directory** — Where to write files, with autonomy guidelines.
3. **Quality standards** — Answer every question, WHAT/WHY/HOW structure, FR-006/FR-007.
4. **Task description** — Group details, files, source root, project name.
5. **Exploration findings** — Formatted findings or fallback message.
6. **Cross-group context** — Summaries of other groups' findings.
7. **Existing docs** — Merge context with content previews.
8. **How to work** — Tool usage instructions.
9. **Other documentation groups** — List of parallel groups for cross-referencing.
10. **Done instructions** — Stop after writing; pipeline scans disk.

## Error handling

- **AuthExpiredError**: Checked at session creation (`documentation-agent.ts:71-76`)
    and during prompting. Propagates immediately.
- **Session creation failure**: Throws with a descriptive error.
- **Retry logic**: The orchestrator retries failed doc agents once
    (`orchestrator.ts:754-811`). If both attempts fail, the group is marked as
    `"failed"` in results.
- **Timeout**: If the 30-minute session timeout is reached, `promptAndWait()`
    returns whatever response parts exist (which may be empty). The agent's
    partial file writes remain on disk.

## Related pages

- [Overview](./overview.md) — high-level pipeline description
- [Exploration Agent](./exploration-agent.md) — produces findings consumed here
- [Session Infrastructure](./session-infrastructure.md) — promptAndWait and extraction
- [Data Pipeline & Architecture](./data-pipeline.md) — sequence diagrams
- [Session Timeout & Completion TSG](../tsgs/session-timeout-and-completion.md)
- [Authentication Failures TSG](../tsgs/authentication-failures-during-sessions.md)
