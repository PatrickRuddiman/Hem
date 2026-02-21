# Exploration & Documentation Agents

The exploration and documentation agents form the core LLM-driven pipeline in
Hem. Together they implement a two-phase approach: first *discover* what
questions the code raises, then *generate* documentation that answers those
questions.

## Why two phases?

Traditional documentation generators describe what code does at a surface level.
Hem's pipeline instead asks "what questions would a reader have after reading
this code?" and produces documentation that answers those questions. The
exploration phase discovers questions about integrations, failure modes,
operational concerns, and architectural decisions. The documentation phase
consumes those findings and writes targeted documentation files.

This separation provides several advantages:

- **Question-driven quality**: Documentation covers operational, conceptual,
    architectural, and troubleshooting concerns rather than restating code.
- **Cross-group awareness**: Each documentation agent receives summaries of
    findings from other groups, enabling cross-references.
- **Resilience**: A failed exploration for one group does not block
    documentation for other groups.

## Components

| Component | File | Purpose |
|-----------|------|---------|
| ExplorationAgent | `src/agents/exploration-agent.ts` | Discovers questions, integrations, and complexity signals |
| DocumentationAgent | `src/agents/documentation-agent.ts` | Generates documentation files answering discovered questions |
| Session infrastructure | `src/session.ts` | Shared utilities: SessionTracker, promptAndWait, JSON/Markdown extraction |

## How the pipeline fits together

The pipeline executes within the orchestrator (`src/orchestrator.ts`):

1. **File discovery** scans the source directory for files.
2. **Grouping** organizes files into related groups.
3. **Exploration** (this group) runs an ExplorationAgent per group in parallel.
4. **Documentation** (this group) runs a DocumentationAgent per group, fed by
   exploration findings.
5. **Post-processing** handles organization, cross-references, and indexing.

The exploration and documentation phases overlap in a streaming pipeline: each
group's documentation agent launches as soon as its exploration finishes, rather
than waiting for all explorations to complete. See the
[data pipeline documentation](./data-pipeline.md) for details.

## OpenCode custom agents

Both agents run as OpenCode custom agents configured at server startup. The
OpenCode SDK's agent system allows Hem to define specialized agents with scoped
permissions:

| Agent name | Mode | Purpose | Key permissions |
|------------|------|---------|-----------------|
| `hem-explore` | Read-only | Code exploration | `edit: deny`, `bash: READ_ONLY_BASH`, `webfetch: allow` |
| `hem-doc` | Writing | Documentation generation | `edit: allow`, `bash: READ_ONLY_BASH`, `webfetch: allow`, `external_directory: allow` |

These agents are configured in the `config.agent` section when calling
`createOpencode()` from `@opencode-ai/sdk`. See the
[exploration agent](./exploration-agent.md) and
[documentation agent](./documentation-agent.md) pages for details on each.

## Related documentation

- [Exploration Agent](./exploration-agent.md) — how the exploration phase works
- [Documentation Agent](./documentation-agent.md) — how documentation generation works
- [Session Infrastructure](./session-infrastructure.md) — SessionTracker, promptAndWait, extraction utilities
- [Data Pipeline & Architecture](./data-pipeline.md) — pipeline diagrams and data flow
- [Authentication & User Preferences](../authentication-and-preferences/overview.md) — auth detection and credential management
- [Session Utilities](./session-infrastructure.md) — session infrastructure and shared utilities
- [Shared Types: FileInfo & FileGroup](../shared-types.md) — shared type definitions

## Troubleshooting guides

- [Session Timeout & Completion Issues](../tsgs/session-timeout-and-completion.md)
- [JSON Extraction & Parse Failures](../tsgs/json-extraction-and-parse-failures.md)
- [Authentication Failures During Sessions](../tsgs/authentication-failures-during-sessions.md)
