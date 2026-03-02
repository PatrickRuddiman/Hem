# Documentation Agent

The DocumentationAgent (`src/agents/documentation-agent.ts`) is an LLM agent that generates documentation files for a single [file group](../discovery-and-grouping/shared-types.md#filegroup). Unlike the [exploration agent](./exploration-agent.md), the doc agent has write permissions and creates Markdown files directly on disk using the edit tool. The pipeline discovers what was written by scanning the destination directory afterward (see [Output Management](../terminal-ui-and-progress/output-management.md#file-scanning)).

## What is the hem-doc agent?

`hem-doc` is a custom agent registered with the OpenCode server via `config.agent` in `createOrchestrator()` (`src/orchestrator.ts:219-221`). It operates as a "writing agent" with elevated permissions compared to the read-only [`hem-explore` agent](./exploration-agent.md#what-is-the-hem-explore-agent).

The doc agent implements:

- **FR-002**: Answers every question discovered during [exploration](./exploration-agent.md).
- **FR-006/FR-007**: References source files by path link only, no verbatim source code in documentation.
- **FR-010**: Follows the Google Markdown style guide.

## Agent permissions

The `hem-doc` agent uses the `writingAgentPermission` set defined at `src/orchestrator.ts:144-149`:

| Permission | Value | Effect |
|---|---|---|
| `edit` | `"allow"` | Can create, modify, and delete files via the edit tool |
| `bash` | `READ_ONLY_BASH` | Same read-only commands as hem-explore (cat, grep, find, etc.) |
| `webfetch` | `"allow"` | Can fetch external URLs to research integration documentation |
| `external_directory` | `"allow"` | Can write files outside the OpenCode working directory |

The `external_directory: "allow"` permission is critical because the documentation destination directory is typically outside the source root where the OpenCode server runs. Without it, the edit tool would reject writes to the destination path.

### Difference from hem-explore

| Capability | hem-explore | hem-doc |
|---|---|---|
| Read source files | Yes (bash, file read) | Yes (bash, file read) |
| Write/edit files | No (`edit: "deny"`) | Yes (`edit: "allow"`) |
| Fetch external docs | Yes | Yes |
| Write outside working directory | No | Yes (`external_directory: "allow"`) |

## How the agent works

The `DocumentationAgent.run()` method (`src/agents/documentation-agent.ts:50-106`) executes a three-step pipeline:

1. **Build prompt**: `DocumentationAgent.buildPrompt()` assembles the generation prompt with [exploration findings](../terminal-ui-and-progress/shared-types.md#explorationfindings-and-its-consumers), cross-group context, existing docs, and quality standards.
2. **Create session**: Calls `session.create()` with title `"Hem: doc — {group.label}"`.
3. **Send prompt and wait**: Calls [`promptAndWait()`](./session-management.md#promptandwait) with `agent: "hem-doc"`. The response is discarded -- the agent writes files directly via the edit tool during the session.

The `run()` method returns `void`. There is no manifest, no file list, no structured output. The pipeline discovers generated files by scanning the destination directory.

## buildPrompt() data flow

The `buildPrompt()` method (`src/agents/documentation-agent.ts:217-470`) assembles a comprehensive prompt from multiple data sources. The following diagram shows how data flows into the prompt:

```mermaid
flowchart TD
    FG[FileGroup<br/>group.id, group.label,<br/>group.type, group.files] --> BP[buildPrompt]
    GC[GenerationContext] --> BP

    GC --> |groupFindings| EF[ExplorationFindings<br/>questions, integrations,<br/>complexitySignals, styleGuides]
    GC --> |explorationFindings| AF[All Findings Array]
    GC --> |existingDocs| ED[Existing Docs<br/>path + full content<br/>up to MAX_RELEVANT_DOCS=10]
    GC --> |mentionedDocPaths| MP[Mentioned Doc Paths<br/>paths only, no content]
    GC --> |destinationPath| DP[Destination Directory]
    GC --> |allGroups| AG[All Groups Summary<br/>id, label, files]
    GC --> |sourceRoot, projectName| Meta[Project Metadata]

    EF --> FF[formatFindings]
    AF --> CGF[summarizeCrossGroupFindings]

    BP --> S1[1. System Instructions<br/>Agent role, write-via-edit-tool]
    BP --> S2[2. Destination Directory<br/>File naming autonomy,<br/>kebab-case, tsgs/ subdirectory]
    BP --> S3[3. Quality Standards<br/>Answer every question,<br/>webfetch for research,<br/>FR-006/FR-007 no code]
    BP --> S4[4. Task Description<br/>Group details, files,<br/>source root, project name]
    FF --> S5[5. Exploration Findings<br/>Formatted as readable text]
    CGF --> S6[6. Cross-Group Context<br/>All other groups' summaries]
    ED --> S7[7. Existing Docs<br/>Full content for relevant,<br/>paths for rest]
    MP --> S7
    BP --> S8[8. How to Work<br/>Search-before-write,<br/>read files, write TSGs]
    AG --> S9[9. Other Groups List<br/>For cross-references]
    BP --> S10[10. When Done<br/>Stop after writing,<br/>no manifest needed]
```

### Prompt sections in detail

1. **System instructions**: Establishes the agent's identity and the fundamental rule: write files via the edit tool, do not return Markdown in response text.

2. **Destination directory**: Grants full autonomy over file naming (kebab-case `.md`), directory structure, and number of files. The only prescribed directory is `tsgs/` for troubleshooting guides.

3. **Quality standards**: Two subsections:
    - "Answer Every Question" -- every exploration question and every integration's operational questions must be addressed.
    - "Documentation quality standards" -- seven principles including WHAT/WHY/HOW structure, FR-006/FR-007 compliance, Google Markdown style, Mermaid diagrams for complexity signals, and cross-references.

4. **Task description**: Group label, ID, type (`vertical` for feature slices, `horizontal` for architectural layers -- see [Shared Types](../discovery-and-grouping/shared-types.md#filegroup)), file paths, source root, and project name.

5. **Exploration findings**: The group's own findings, formatted via `formatFindings()` into readable bullet lists organized by questions, integrations, complexity signals, style guides, and cross-group dependencies.

6. **Cross-group context**: Summaries of all other groups' findings via `summarizeCrossGroupFindings()`.

7. **Existing docs**: Search-before-write instructions with SKIP/UPDATE/CREATE decision criteria. See [Existing documentation merge](#existing-documentation-merge) below.

8. **How to work**: Six-step workflow (search before writing, read files with tools, answer every question, write files directly, generate diagrams, write TSGs, link to related pages).

9. **Other groups**: List of other documentation groups being generated concurrently, for cross-reference link targets.

10. **When done**: Instructs the agent to simply stop after writing. No manifest or structured output is needed.

## Existing documentation merge

When the destination directory already contains documentation files, the doc agent receives them in two tiers:

### Full content (existingDocs)

The `existingDocs` array in [`GenerationContext`](../terminal-ui-and-progress/shared-types.md#explorationfindings-and-its-consumers) (`src/types.ts:150`) contains up to `MAX_RELEVANT_DOCS` (10) files that are most relevant to the current group. Each entry includes:

- `path` -- Relative path in the destination directory.
- `content` -- Full Markdown content of the file.

These are embedded directly in the prompt under the heading "Most relevant existing docs (full content)" so the agent can assess whether they need updating.

### Paths only (mentionedDocPaths)

The `mentionedDocPaths` array (`src/types.ts:156`) lists paths of all other existing docs that were not selected as highly relevant. The agent knows these files exist but does not receive their content. It can read them using `cat` or `grep` via bash if needed.

### Search-before-write protocol

The prompt instructs the agent to follow a decision protocol before writing any file (`src/agents/documentation-agent.ts:358-419`):

1. **Search**: Run `find ... | xargs grep -li '<keyword>'` in the destination directory.
2. **Read**: Use `cat` to assess matching files.
3. **Decide**:
    - **SKIP** if an existing doc already covers the topic accurately.
    - **UPDATE** if an existing doc is stale or incomplete (edit in place, preserve accurate content).
    - **CREATE** if no existing doc covers the topic.

The agent may delegate the search to a subagent if it prefers. Content-only changes are enforced -- the agent is told not to rename, move, or delete existing files.

## Cross-group context

The `summarizeCrossGroupFindings()` method (`src/agents/documentation-agent.ts:181-202`) builds a compact summary of all other groups' exploration findings. For each group other than the current one, it includes:

- Group ID and summary paragraph.
- Integration names (if any).
- Declared cross-group dependencies (if any).

**All other groups are included**, not just those with declared dependencies on the current group. This is intentional -- it gives the doc agent maximum awareness for discovering cross-references that the exploration phase may not have explicitly detected. The filtering is only by `currentGroupId` to exclude the current group's own findings.

### formatFindings()

The `formatFindings()` method (`src/agents/documentation-agent.ts:113-175`) converts `ExplorationFindings` into readable Markdown-formatted text for embedding in the prompt:

- Summary paragraph.
- Questions listed with `[category]` prefix and context/suggestedSource.
- Integrations with type, source files, official docs URL, and operational questions.
- Complexity signals with type, description, suggested diagram type, and involved files.
- Style guides with name, type, file path, and description.
- Cross-group dependencies as a comma-separated list.

## File discovery design

The doc agent writes files directly to the destination directory during its session. The pipeline discovers what was produced by scanning the destination directory after all doc agents complete. This design:

- **Avoids coupling**: The pipeline does not need to know the agent's file naming conventions.
- **Handles partial writes**: If the agent times out or fails mid-session, whatever files were already written to disk are preserved.
- **Supports agent autonomy**: The agent can create subdirectories, split topics across files, or consolidate as it sees fit.

The scan is performed by `scanExistingDocs()` in the orchestrator, which uses `fast-glob` to find all `.md` files in the destination directory. See [Output Management](../terminal-ui-and-progress/output-management.md#file-scanning) for details on how scanning works. The same fast-glob library is also used for [source file discovery](../discovery-and-grouping/integration-reference.md#fast-glob).

## Error handling

- **Session creation failure**: Throws immediately. The orchestrator catches and marks the group as failed.
- **Auth expiration**: `AuthExpiredError` propagates through `promptAndWait()`. See [Session Management -- AuthExpiredError Propagation](./session-management.md#authexpirederror-propagation).
- **Timeout**: If the session exceeds `MAX_PROMPT_TIMEOUT_MS` (30 minutes), `promptAndWait()` returns whatever exists. Since the agent writes files directly, partial results may already be on disk.
- **Retry**: The orchestrator provides one automatic retry for doc agent failures (tracked via [`GenerationSession.retryCount`](../terminal-ui-and-progress/shared-types.md#groupstatus-generationsession-and-generationresult)). On the second failure, the group is permanently marked as failed in `GenerationResult`.

## Related documentation

- [Pipeline Overview](./overview.md) -- End-to-end pipeline architecture and streaming design
- [Session Management](./session-management.md) -- promptAndWait(), SessionTracker, timeout handling
- [Exploration Agent](./exploration-agent.md) -- How exploration findings are produced
- [File Discovery & Grouping](../discovery-and-grouping/overview.md) -- How FileGroups are constructed
- [Shared Types (Discovery)](../discovery-and-grouping/shared-types.md) -- `FileInfo` and `FileGroup` interfaces consumed by this agent
- [Shared Types (UI)](../terminal-ui-and-progress/shared-types.md) -- `ExplorationFindings`, `GenerationContext`, and `GenerationResult`
- [Terminal UI & Progress Reporting](../terminal-ui-and-progress/overview.md) -- How generation progress is displayed
- [Progress Dashboard](../terminal-ui-and-progress/progress-dashboard.md) -- `GroupRow` component that renders per-group status
- [Output Management](../terminal-ui-and-progress/output-management.md) -- Destination directory file scanning and path safety
- [Discovery Integration Reference](../discovery-and-grouping/integration-reference.md) -- fast-glob and OpenCode SDK operational details used by discovery and grouping
- [Organization Agent](../inter-agent-communication/organization-agent.md) -- Post-generation organization that restructures doc agent output
- [Index Agent](../inter-agent-communication/index-agent.md) -- Post-generation agent that builds the `index.md` landing page from doc agent output
- [Incremental Generation](../incremental-generation/overview.md) -- How the pipeline decides which file groups need re-documentation
- [Changelog Management](../incremental-generation/changelog-management.md) -- How `detectChangedDocs()` records which documentation files changed
- [Troubleshooting](../inter-agent-communication/troubleshooting.md) -- Debugging the organization pass that processes doc agent output
