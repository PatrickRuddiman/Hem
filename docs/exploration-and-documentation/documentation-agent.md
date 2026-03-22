# Documentation Agent

The DocumentationAgent (`src/agents/documentation-agent.ts`) is an LLM agent that generates documentation files for a single [file group](../discovery-and-grouping/shared-types.md#filegroup). Unlike the [exploration agent](./exploration-agent.md), the doc agent has write permissions and creates Markdown files directly on disk using the edit tool. The pipeline discovers what was written by scanning the destination directory afterward (see [Output Management](../terminal-ui-and-progress/output-management.md#file-scanning)).

## What is the hem-doc agent?

`hem-doc` is a custom agent registered with the OpenCode server via the agent permission configuration in `createOrchestrator()`. It operates as a "writing agent" with elevated permissions compared to the read-only [`hem-explore` agent](./exploration-agent.md#what-is-the-hem-explore-agent).

The doc agent implements:

- **FR-002**: Answers every question discovered during [exploration](./exploration-agent.md).
- **FR-006/FR-007**: References source files by path link only, no verbatim source code in documentation.
- **FR-010**: Follows the Google Markdown style guide.

## Agent permissions

The `hem-doc` agent uses the writing-agent permission set configured in `src/providers/opencode.ts`:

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

The `DocumentationAgent.run()` method (`src/agents/documentation-agent.ts:43-68`) executes a three-step pipeline:

1. **Build prompt**: `DocumentationAgent.buildPrompt()` assembles the generation prompt with exploration findings, cross-group context, existing docs, and quality standards.
2. **Create session**: Calls `this.provider.createSession()` (inherited from `BaseAgent`, `src/agents/base-agent.ts:48-57`) with auth-error handling.
3. **Send prompt**: Calls `this.provider.prompt(sessionId, prompt, { agent: "hem-doc" })` (`src/agents/documentation-agent.ts:63`). The response is discarded -- the agent writes files directly via the edit tool during the session.

The `run()` method returns `void`. There is no manifest, no file list, no structured output. The pipeline discovers generated files by scanning the destination directory.

## buildPrompt() data flow

The `buildPrompt()` method (`src/agents/documentation-agent.ts:104-350`) assembles a comprehensive prompt from multiple data sources. The following diagram shows how data flows into the prompt:

```mermaid
flowchart TD
    FG[FileGroup<br/>group.id, group.label,<br/>group.type, group.files] --> BP[buildPrompt]
    GC[GenerationContext] --> BP

    GC --> |groupFindings| EF[ExplorationFindings<br/>groupId + text]
    GC --> |explorationFindings| AF[All Findings Array]
    GC --> |existingDocs| ED[Existing Docs<br/>path + full content]
    GC --> |mentionedDocPaths| MP[Mentioned Doc Paths<br/>paths only, no content]
    GC --> |destinationPath| DP[Destination Directory]
    GC --> |allGroups| AG[All Groups Summary<br/>id, label, files]
    GC --> |sourceRoot, projectName| Meta[Project Metadata]

    EF --> FF[formatFindings<br/>returns findings.text directly]
    AF --> CGF[summarizeCrossGroupFindings<br/>filters by currentGroupId]

    BP --> S1[1. System Instructions]
    BP --> S2[2. Destination Directory]
    BP --> S3[3. Quality Standards]
    BP --> S4[4. Task Description]
    FF --> S5[5. Exploration Findings]
    CGF --> S6[6. Cross-Group Context]
    ED --> S7[7. Existing Docs]
    MP --> S7
    BP --> S8[8. How to Work]
    AG --> S9[9. Other Groups List]
    BP --> S10[10. When Done]
```

### Prompt sections in detail

1. **System instructions** (`documentation-agent.ts:113-121`): Establishes the agent's identity and the fundamental rule: write files via the edit tool, do not return Markdown in response text.

2. **Destination directory** (`documentation-agent.ts:124-140`): Grants full autonomy over file naming (kebab-case `.md`), directory structure, and number of files.

3. **Quality standards** (`documentation-agent.ts:143-187`): Two subsections:
    - "Answer Every Question" -- every exploration question and every integration's operational questions must be addressed. The agent should use `webfetch` to research answers from official docs URLs.
    - "Documentation quality standards" -- seven principles including WHAT/WHY/HOW structure, FR-006/FR-007 compliance, Google Markdown style, Mermaid diagrams for complexity signals, and cross-references.

4. **Task description** (`documentation-agent.ts:190-205`): Group label, ID, type (`vertical` for feature slices, `horizontal` for architectural layers -- see [Shared Types](../discovery-and-grouping/shared-types.md#filegroup)), file paths, source root, and project name. File names follow [kebab-case conventions](../helpers/string-transformations.md#tokebabcaseinput) produced by `toKebabCase()`.

5. **Exploration findings** (`documentation-agent.ts:208-220`): The group's own findings, embedded via `formatFindings()`. This method is a single-line passthrough (`documentation-agent.ts:75-77`) that returns `findings.text` directly -- the full natural-language exploration report.

6. **Cross-group context** (`documentation-agent.ts:223-235`): Summaries of all other groups' findings via `summarizeCrossGroupFindings()`.

7. **Existing docs** (`documentation-agent.ts:238-303`): Search-before-write instructions with SKIP/UPDATE/CREATE decision criteria. See [Existing documentation merge](#existing-documentation-merge) below.

8. **How to work** (`documentation-agent.ts:306-323`): Six-step workflow (search before writing, read files with tools, answer every question, write files directly, generate diagrams, link to related pages).

9. **Other groups** (`documentation-agent.ts:326-339`): List of other documentation groups being generated concurrently, for cross-reference link targets.

10. **When done** (`documentation-agent.ts:342-347`): Instructs the agent to simply stop after writing. No manifest or structured output is needed. The pipeline will scan the destination directory to discover what was written.

## Existing documentation merge

When the destination directory already contains documentation files, the doc agent receives them in two tiers:

### Full content (existingDocs)

The `existingDocs` array in `GenerationContext` (`src/types.ts`) contains files that are most relevant to the current group. Each entry includes:

- `path` -- Relative path in the destination directory.
- `content` -- Full Markdown content of the file.

These are embedded directly in the prompt under the heading "Most relevant existing docs (full content)" so the agent can assess whether they need updating.

### Paths only (mentionedDocPaths)

The `mentionedDocPaths` array lists paths of all other existing docs that were not selected as highly relevant. The agent knows these files exist but does not receive their content. It can read them using `cat` or `grep` via bash if needed.

### Search-before-write protocol

The prompt instructs the agent to follow a decision protocol before writing any file (`src/agents/documentation-agent.ts:288-303`):

1. **Search**: Run `find ... | xargs grep -li '<keyword>'` in the destination directory.
2. **Read**: Use `cat` to assess matching files.
3. **Decide**:
    - **SKIP** if an existing doc already covers the topic accurately.
    - **UPDATE** if an existing doc is stale or incomplete (edit in place, preserve accurate content).
    - **CREATE** if no existing doc covers the topic.

The agent may delegate the search to a subagent if it prefers. Content-only changes are enforced -- the agent is told not to rename, move, or delete existing files.

## Cross-group context

The `summarizeCrossGroupFindings()` method (`src/agents/documentation-agent.ts:82-89`) builds a compact summary of all other groups' exploration findings. For each group other than the current one, it emits a heading with the group ID followed by the full exploration text:

```
### {groupId}
{findings.text}
```

**All other groups are included**, not just those with declared dependencies on the current group. This is intentional -- it gives the doc agent maximum awareness for discovering cross-references that the exploration phase may not have explicitly detected. The filtering is only by `currentGroupId` to exclude the current group's own findings.

### formatFindings()

The `formatFindings()` method (`src/agents/documentation-agent.ts:75-77`) is a single-line passthrough:

It returns `findings.text` directly -- the full natural-language exploration report produced by the exploration agent. Since `ExplorationFindings` now contains only `{ groupId, text }` (no structured fields), there is no formatting, transformation, or field extraction. The exploration text is embedded as-is into the documentation prompt.

## File discovery design

The doc agent writes files directly to the destination directory during its session. The pipeline discovers what was produced by scanning the destination directory after all doc agents complete. This design:

- **Avoids coupling**: The pipeline does not need to know the agent's file naming conventions.
- **Handles partial writes**: If the agent times out or fails mid-session, whatever files were already written to disk are preserved.
- **Supports agent autonomy**: The agent can create subdirectories, split topics across files, or consolidate as it sees fit.

The scan is performed by `scanExistingDocs()` in the orchestrator, which uses `fast-glob` to find all `.md` files in the destination directory. See [Output Management](../terminal-ui-and-progress/output-management.md#file-scanning) for details on how scanning works.

## Error handling

- **Session creation failure**: Throws immediately (from `BaseAgent.createSession()`). The orchestrator catches and marks the group as failed.
- **Auth expiration**: `AuthExpiredError` propagates through the Provider's internal session management. See [Session Management -- AuthExpiredError Propagation](./session-management.md#authexpirederror-propagation).
- **Timeout**: Per-agent timeout is controlled by `DOCUMENTATION_TIMEOUT_MS` (10 minutes, `session.ts:36`) and the hard ceiling `MAX_PROMPT_TIMEOUT_MS` (30 minutes, `session.ts:28`). Since the agent writes files directly, partial results may already be on disk when a timeout occurs.
- **Retry**: The orchestrator provides one automatic retry for doc agent failures (tracked via [`GenerationSession.retryCount`](../terminal-ui-and-progress/shared-types.md#groupstatus-generationsession-and-generationresult)). On the second failure, the group is permanently marked as failed in `GenerationResult`.

## Related documentation

- [Pipeline Overview](./overview.md) -- End-to-end pipeline architecture and streaming design
- [Session Management](./session-management.md) -- SessionTracker, timeout handling (used internally by Provider)
- [Exploration Agent](./exploration-agent.md) -- How exploration findings are produced
- [Merge Utilities](./merge-utils.md) -- How parallel exploration findings are merged before reaching this agent
- [File Discovery & Grouping](../discovery-and-grouping/overview.md) -- How FileGroups are constructed
- [Shared Types (Discovery)](../discovery-and-grouping/shared-types.md) -- `FileInfo` and `FileGroup` interfaces consumed by this agent
- [Shared Types (UI)](../terminal-ui-and-progress/shared-types.md) -- `ExplorationFindings`, `GenerationContext`, and `GenerationResult`
- [Terminal UI & Progress Reporting](../terminal-ui-and-progress/overview.md) -- How generation progress is displayed
- [Output Management](../terminal-ui-and-progress/output-management.md) -- Destination directory file scanning and path safety
- [Per-Agent Permission Matrix](../providers/permission-matrix.md) -- complete
  permission profiles for all agents including hem-doc
- [Organization Agent](../inter-agent-communication/organization-agent.md) -- Post-generation organization that restructures doc agent output
- [Incremental Generation](../incremental-generation/overview.md) -- How the pipeline decides which file groups need re-documentation
