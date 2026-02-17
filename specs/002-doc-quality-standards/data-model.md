# Data Model: Documentation Quality Standards & Agent Prompt System

**Branch**: `002-doc-quality-standards` | **Date**: 2026-02-17
**Prerequisites**: [plan.md](./plan.md), [research.md](./research.md)

## New Entities

### ExplorationFindings

Output of the ExplorationAgent for a single file group. Captures what questions the code asks, integrations discovered, complexity signals, and cross-group dependencies.

| Field | Type | Description |
|-------|------|-------------|
| `groupId` | `string` | The `FileGroup.id` this exploration covers |
| `questions` | `CodeQuestion[]` | Questions the code asks that documentation should answer |
| `integrations` | `IntegrationDiscovery[]` | External services, libraries, and integrations found |
| `complexitySignals` | `ComplexitySignal[]` | Indicators that a diagram or deeper explanation is warranted |
| `crossGroupDependencies` | `string[]` | IDs of other file groups this group depends on or shares entities with |
| `styleGuides` | `StyleGuideReference[]` | Style guides, brand guidelines, or design system artifacts found |
| `summary` | `string` | One-paragraph summary of what the group does and why it exists |

---

### CodeQuestion

A question that the code raises which documentation should answer.

| Field | Type | Description |
|-------|------|-------------|
| `question` | `string` | The question, phrased as a reader would ask it (e.g., "Where is the telemetry data stored?") |
| `context` | `string` | What in the source code raised this question (e.g., "Call to `AddApplicationInsights()` in `startup.ts:42`") |
| `category` | `"operational" \| "conceptual" \| "architectural" \| "troubleshooting"` | Question classification |
| `suggestedSource` | `string \| undefined` | Where the answer might be found (e.g., "Azure Application Insights docs") |

---

### IntegrationDiscovery

An external integration or dependency discovered in the source code.

| Field | Type | Description |
|-------|------|-------------|
| `name` | `string` | Integration name (e.g., "Application Insights", "PostgreSQL", "Redis") |
| `type` | `"cloud-service" \| "database" \| "messaging" \| "auth" \| "monitoring" \| "storage" \| "other"` | Integration category |
| `sourceLocations` | `string[]` | File paths where this integration is configured or used |
| `officialDocsUrl` | `string \| undefined` | URL to the official documentation (discovered via webfetch or inferred) |
| `operationalQuestions` | `string[]` | Operational questions this integration raises (e.g., "How to access the dashboard?") |

---

### ComplexitySignal

An indicator that a section of the codebase warrants a diagram or deeper architectural explanation.

| Field | Type | Description |
|-------|------|-------------|
| `type` | `"multi-service" \| "database-schema" \| "data-flow" \| "infrastructure" \| "state-machine"` | Type of complexity |
| `description` | `string` | What makes this complex (e.g., "5 database tables with foreign key relationships") |
| `involvedFiles` | `string[]` | Files that contribute to this complexity |
| `diagramType` | `"flowchart" \| "sequence" \| "er" \| "c4" \| "state"` | Suggested Mermaid diagram type |

---

### StyleGuideReference

A style guide, brand guideline, or design system artifact discovered in the codebase.

| Field | Type | Description |
|-------|------|-------------|
| `name` | `string` | Name of the guide (e.g., "ESLint config", "Brand colors", "Design tokens") |
| `filePath` | `string` | Path to the configuration or guide file |
| `type` | `"coding-style" \| "brand" \| "design-system" \| "linter" \| "formatter" \| "other"` | Guide category |
| `description` | `string` | Brief description of what this guide governs |

---

### MergeDecision

Output of the MergeAgent for a single documentation page, describing how to handle existing content.

| Field | Type | Description |
|-------|------|-------------|
| `outputPath` | `string` | Relative path of the documentation page |
| `action` | `"use-generated" \| "preserve-existing" \| "merge" \| "mark-deprecated" \| "remove"` | Merge action to take |
| `existingContent` | `string \| undefined` | The existing documentation content (if it exists) |
| `mergedContent` | `string \| undefined` | The merged result (only when `action` is `"merge"`) |
| `rationale` | `string` | Why this merge decision was made |
| `preservedSections` | `string[]` | Headings of sections preserved from existing docs |
| `updatedSections` | `string[]` | Headings of sections updated from generated docs |
| `addedSections` | `string[]` | Headings of new sections added |

---

### AgentPermissionConfig

Permission configuration for a single agent class.

| Field | Type | Description |
|-------|------|-------------|
| `agentName` | `string` | OpenCode agent name (e.g., `"hemline-explore"`) |
| `edit` | `"allow" \| "deny"` | Edit permission (always `"deny"` for all hemline agents) |
| `bash` | `Record<string, "allow" \| "deny"> \| "allow" \| "deny"` | Bash permission — glob-pattern allowlist or simple allow/deny |
| `webfetch` | `"allow" \| "deny"` | Webfetch permission |

---

### TSGPage

A troubleshooting guide page — specialized documentation page with operational content.

| Field | Type | Description |
|-------|------|-------------|
| `topicId` | `string` | References a `PlannedTopic.id` |
| `title` | `string` | TSG title (e.g., "Database Connectivity Troubleshooting") |
| `content` | `string` | Full Markdown content (may include operational code blocks) |
| `outputPath` | `string` | Always under `tsgs/` directory (e.g., `tsgs/database-connectivity.md`) |
| `relatedFeatureIds` | `string[]` | IDs of feature pages that link to this TSG |
| `symptoms` | `string[]` | Common symptoms this TSG addresses |
| `commands` | `string[]` | Operational commands included in this TSG (permitted per FR-006 exception) |

---

## Modified Entities

### DocumentationPlan (MODIFIED)

Added fields for TSG planning and exploration phase tracking.

| Field | Type | Change | Description |
|-------|------|--------|-------------|
| `tsgTopics` | `PlannedTopic[]` | **ADDED** | Planned TSG pages for the `tsgs/` folder |
| `explorationRequired` | `boolean` | **ADDED** | Whether Phase 5A exploration is needed (always `true` in this feature) |

---

### PlannedTopic (MODIFIED)

Added TSG type support.

| Field | Type | Change | Description |
|-------|------|--------|-------------|
| `level` | (enum) | **MODIFIED** | Added `"tsg"` to the union: `"overview" \| "module" \| "component" \| "tsg"` |
| `tsgSymptoms` | `string[] \| undefined` | **ADDED** | Symptoms this TSG addresses (only for `level: "tsg"`) |

---

### GenerationContext (MODIFIED)

Added exploration findings for cross-group awareness during documentation generation.

| Field | Type | Change | Description |
|-------|------|--------|-------------|
| `explorationFindings` | `ExplorationFindings[]` | **ADDED** | All exploration findings from Phase 5A |
| `groupFindings` | `ExplorationFindings \| undefined` | **ADDED** | This specific group's exploration findings |
| `existingDocs` | `{ path: string; content: string }[]` | **ADDED** | Existing documentation files found in destination |

---

### PageTemplateData (MODIFIED)

Revised to match the new WHAT/WHY/HOW template structure.

| Field | Type | Change | Description |
|-------|------|--------|-------------|
| `examples` | ~~`string`~~ | **REMOVED** | Violated FR-006 (no verbatim source code) |
| `explanation` | ~~`string`~~ | **REMOVED** | Replaced by `architectureDesign` and `keyConcepts` |
| `overview` | `string` | **MODIFIED** | Now conveys WHAT and WHY (not just WHAT) |
| `architectureDesign` | `string` | **ADDED** | HOW section — design decisions, patterns, architecture |
| `keyConcepts` | `string` | **ADDED** | Key concepts, entities, and domain terminology |
| `integrationDetails` | `string \| undefined` | **ADDED** | Answers to operational questions about integrations |
| `diagrams` | `string \| undefined` | **ADDED** | Mermaid diagram blocks (if complexity warrants) |
| `tsgLinks` | `Array<{ title: string; path: string }>` | **ADDED** | Links to related TSG pages |

---

### ProgressState (MODIFIED)

Added phases for exploration and merge.

| Field | Type | Change | Description |
|-------|------|--------|-------------|
| `phase` | (enum) | **MODIFIED** | Added `"exploration"` and `"merge"` to the union |
| `explorationStatuses` | `GroupStatus[]` | **ADDED** | Per-group status for the exploration dashboard |
| `mergeResult` | `{ preserved: number; updated: number; added: number } \| undefined` | **ADDED** | Merge phase result |

---

### SessionClient (MODIFIED)

Added agent selection to `sendPrompt()`.

| Field | Type | Change | Description |
|-------|------|--------|-------------|
| `sendPrompt` | method | **MODIFIED** | Signature changes from `(sessionId, prompt)` to `(sessionId, prompt, options?)` where `options` includes `{ agent?: string }` |

---

## State Transitions

### ExplorationFindings Lifecycle

```
(created by ExplorationAgent.run())
  → collected into allFindings array
  → passed to DocumentationAgent as context
  → passed to ArchitectureAgent as context
```

### MergeDecision Lifecycle

```
(created by MergeAgent.run())
  → "use-generated": generated content written as-is
  → "preserve-existing": existing content kept, possibly reformatted
  → "merge": merged content replaces both existing and generated
  → "mark-deprecated": existing page updated with deprecation notice
  → "remove": existing page deleted
```

### Revised Pipeline Phase Sequence

```
discovery → grouping → planning → exploration → generation → architecture
  → merge (conditional) → dedup → indexing → complete
                                              → error (any phase)
```

## Relationships

```
FileGroup
  └─→ ExplorationAgent.run()
        └─→ ExplorationFindings
              ├── CodeQuestion[]
              ├── IntegrationDiscovery[]
              ├── ComplexitySignal[]
              └── StyleGuideReference[]

ExplorationFindings[] (all groups)
  ├─→ DocumentationAgent.run(group, findings)
  │     └─→ DocumentationPage (with WHAT/WHY/HOW structure)
  │           ├── TSG links → TSGPage[]
  │           └── Mermaid diagrams (if ComplexitySignal detected)
  ├─→ ArchitectureAgent.run(allFindings)
  │     └─→ architecture.md with system-level Mermaid diagrams
  └─→ MergeAgent.run(generatedPages, existingDocs)
        └─→ MergeDecision[]
              └─→ final DocumentationPage[] (merged)
```
