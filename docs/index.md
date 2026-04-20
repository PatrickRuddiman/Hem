# hem Documentation

Hem is an AI-powered documentation generator that produces a complete,
cross-referenced documentation site from any source code directory. It addresses
the two persistent failure modes of manual documentation -- it never gets
written, or it drifts out of date -- by treating documentation as a derived
artifact, generated from source on demand with no human authoring required.

A single `npx @pruddiman/hem` invocation scans your codebase, clusters related files into
coherent topics, and orchestrates multiple LLM-powered agents to explore the
code, generate Markdown pages, eliminate redundancy, inject cross-references,
synthesize an architecture overview, and produce a navigable index. The result is
a documentation site that reflects the current state of the code, not what
someone remembered to write down months ago. On subsequent runs, Hem uses
`git diff` to re-document only the files that changed, saving LLM tokens,
wall-clock time, and API quota.

Hem is built for software engineers and teams who want accurate, up-to-date
project documentation without the maintenance burden. It supports any codebase
and works with multiple LLM providers -- OAuth, API keys, or free models via the
OpenCode catalog -- so there is no vendor lock-in.

## Key concepts

- **Pipeline**: Hem runs a multi-phase sequential pipeline -- discovery,
  grouping, exploration, documentation, organization, cross-referencing,
  architecture overview, and indexing -- where each phase feeds typed data into
  the next.
- **Agents**: Specialized LLM-powered sessions (such as `hem-explore`,
  `hem-doc`, `hem-org`) that perform specific tasks with least-privilege
  permissions enforced per agent type. Agents write files directly to disk via
  the OpenCode edit tool.
- **Provider abstraction**: A pluggable `Provider` interface with two concrete
  implementations -- `OpenCodeProvider` (backed by `@opencode-ai/sdk`) and
  `CopilotProvider` (backed by `@github/copilot-sdk`) -- insulating all agent
  logic from backend differences.
- **File groups**: Source files are clustered into semantic groups -- either
  feature verticals (files implementing a single feature end-to-end) or
  architectural layers (files sharing a structural role). Each group becomes one
  or more documentation pages.
- **Exploration findings**: Structured output from the exploration phase that
  captures questions the code raises, integrations it depends on, complexity
  signals, and cross-group dependencies. These findings drive all downstream
  documentation generation.
- **Streaming gates**: Exploration and documentation overlap per group. A
  group's documentation agent launches as soon as its exploration completes,
  rather than waiting for all explorations to finish.
- **Arbiter and decision queue**: A coordinator agent that issues structured
  decisions (MERGE, DELETE, UPDATE-LINKS) to parallel organization workers,
  sequenced through a filesystem-watcher-based decision queue to prevent race
  conditions.
- **Search index**: A SQLite FTS5 index with WAL mode that gives agents fast,
  ranked access to existing documentation, exposed to agent sessions through an
  MCP (Model Context Protocol) server over stdio.
- **Incremental generation**: On subsequent runs, Hem records the git commit SHA
  in a changelog and uses `git diff` to scope documentation generation to only
  changed files.
- **Resource-aware concurrency**: System memory and CPU are inspected at startup
  to compute safe parallelism ceilings, with multi-agent scaling that partitions
  large projects across up to eight sub-agents per group.

## Reading guide

**New to the project?** Start with the
[Architecture Overview](./architecture.md), which describes the full pipeline,
the agent permission model, data flow between phases, error handling strategy,
and all major design decisions. It is the single best document for understanding
how Hem works end-to-end.

From there, the documentation is organized into sections that each cover a major
subsystem. The recommended reading order follows the pipeline itself:

1. **CLI and pipeline orchestration** documents the command-line interface, the
   full generation pipeline sequence, the streaming orchestrator that overlaps
   exploration and documentation phases, resource-aware concurrency control, and
   troubleshooting for exit codes, auth expiration, and worktree crash recovery.

2. **Authentication** covers how Hem detects existing credentials, guides new
   users through first-run setup, resolves which LLM model to use (with a
   precedence chain across `--model` flag, project config, user preferences, and
   free model fallback), fetches free models from the OpenCode Zen catalog with
   24-hour caching, and persists preferences to `~/.config/hem/preferences.json`.

3. **Provider abstraction** explains the `Provider` interface that insulates
   every agent from LLM backend differences, the per-agent permission matrix
   (edit, bash, webfetch allowlists), SSE event streaming for real-time session
   monitoring, and MCP tool registration for inter-agent communication and
   documentation search.

4. **Agent base class and session lifecycle** covers the abstract `BaseAgent`
   class that all agent subclasses inherit from, the `SessionTracker` with
   poll-plus-SSE completion detection and parent-child subagent hierarchy
   tracking, and timeout enforcement.

5. **File discovery and grouping** covers how Hem scans source directories,
   classifies files as text or binary via null-byte heuristic, infers project
   names from manifest files, and clusters files into documentation topics using
   either LLM-powered semantic analysis (with chunked fan-out/fan-in for large
   projects and SHA-256 cache invalidation) or a deterministic three-pass
   heuristic fallback.

6. **Exploration and documentation generation** explains the two-phase core of
   the pipeline: read-only exploration agents discover what the code does and
   produce structured findings, then writing agents consume those findings and
   produce Markdown documentation through a 10-section prompt assembly process
   with SKIP/UPDATE/CREATE decision delegation.

7. **Inter-agent communication and broadcast** documents the parallel
   organization architecture, the arbiter coordination pattern, the MCP
   broadcast relay with SSE-based targeted message routing, the five message
   types (LINK-ADDED, SUGGESTION, ACK, DECISION, RECALL), and the decision
   queue state machine that prevents race conditions during MERGE and DELETE
   operations.

8. **Cross-references** covers how inter-document hyperlinks are validated and
   injected by parallel workers coordinated through an arbiter agent, including
   the RECALL mechanism for post-completion fixes.

9. **Post-processing** describes the architecture and index agents that run
   concurrently at the end of the pipeline, each implementing a two-track
   execution path -- single-pass for small inputs, chunked
   summarize-then-synthesize for large ones.

10. **Search index and MCP server** documents the SQLite FTS5 search index, the
    incremental update strategy (git-diff fast path with SHA-256 content
    hashing), the read-only MCP server exposing `search_docs` and
    `get_docs_for_source` tools, and how the orchestrator uses search results to
    select relevant context for agent prompts.

11. **Incremental generation and changelog** explains how Hem avoids redundant
    work across successive runs by tracking git commit SHAs, computing diffs,
    and scoping generation to only changed files, including the four run modes
    (initial, incremental, forced full, and fallback).

12. **Terminal UI and progress reporting** describes the Ink/React real-time
    dashboard with per-group status and sub-agent progress tracking, the
    non-TTY fallback for CI environments, and output path safety.

13. **Shared helpers and utilities** covers the stateless functions used across
    the codebase: string transformations, path validation, the three-strategy
    LLM response parsing pipeline, and time formatting.

## Quick navigation

- [Architecture Overview](./architecture.md) — High-level system design and component interactions

## Agent Base And Lifecycle

- [Base Agent](./agent-base-and-lifecycle/base-agent.md)
- [Overview](./agent-base-and-lifecycle/overview.md)
- [Provider Contract](./agent-base-and-lifecycle/provider-contract.md)
- [Session Tracker](./agent-base-and-lifecycle/session-tracker.md)

## Authentication

- [Free Model Catalog](./authentication/free-model-catalog.md)
- [Integration Reference](./authentication/integration-reference.md)
- [Model Resolution](./authentication/model-resolution.md)
- [Overview](./authentication/overview.md)
- [Preferences And Config](./authentication/preferences-and-config.md)
- [Troubleshooting](./authentication/troubleshooting.md)

## Cli And Pipeline

- [Integration Reference](./cli-and-pipeline/integration-reference.md)
- [Orchestrator](./cli-and-pipeline/orchestrator.md)
- [Overview](./cli-and-pipeline/overview.md)
- [Pipeline Phases](./cli-and-pipeline/pipeline-phases.md)
- [Resource Management](./cli-and-pipeline/resource-management.md)
- [Troubleshooting](./cli-and-pipeline/troubleshooting.md)

## Cross References

- [Message Protocol](./cross-references/message-protocol.md)
- [Overview](./cross-references/overview.md)
- [Parallel Orchestration](./cross-references/parallel-orchestration.md)
- [Troubleshooting](./cross-references/troubleshooting.md)

## Discovery And Grouping

- [File Discovery](./discovery-and-grouping/file-discovery.md)
- [Heuristic Grouping](./discovery-and-grouping/heuristic-grouping.md)
- [Integration Reference](./discovery-and-grouping/integration-reference.md)
- [LLM Grouping Agent](./discovery-and-grouping/llm-grouping-agent.md)
- [Overview](./discovery-and-grouping/overview.md)
- [Shared Types](./discovery-and-grouping/shared-types.md)

## Exploration And Documentation

- [Documentation Agent](./exploration-and-documentation/documentation-agent.md)
- [Exploration Agent](./exploration-and-documentation/exploration-agent.md)
- [Merge Utils](./exploration-and-documentation/merge-utils.md)
- [Overview](./exploration-and-documentation/overview.md)
- [Session Management](./exploration-and-documentation/session-management.md)

## Helpers

- [LLM Response Parsing](./helpers/llm-response-parsing.md)
- [Path Validation](./helpers/path-validation.md)
- [Shared Helpers Overview](./helpers/shared-helpers-overview.md)
- [String Transformations](./helpers/string-transformations.md)
- [Time Formatting](./helpers/time-formatting.md)

## Incremental Generation

- [Changelog Management](./incremental-generation/changelog-management.md)
- [Diff Scoping](./incremental-generation/diff-scoping.md)
- [Integration Reference](./incremental-generation/integration-reference.md)
- [Overview](./incremental-generation/overview.md)

## Inter Agent Communication

- [Arbiter Agent](./inter-agent-communication/arbiter-agent.md)
- [Broadcast MCP Server](./inter-agent-communication/broadcast-mcp-server.md)
- [Decision Queue](./inter-agent-communication/decision-queue.md)
- [Message Routing](./inter-agent-communication/message-routing.md)
- [Organization Agent](./inter-agent-communication/organization-agent.md)
- [Overview](./inter-agent-communication/overview.md)
- [Troubleshooting](./inter-agent-communication/troubleshooting.md)

## Post Processing

- [Architecture Agent](./post-processing/architecture-agent.md)
- [Index Agent](./post-processing/index-agent.md)
- [Operational Reference](./post-processing/operational-reference.md)
- [Overview](./post-processing/overview.md)

## Providers

- [Copilot Provider](./providers/copilot-provider.md)
- [OpenCode Provider](./providers/opencode-provider.md)
- [Overview](./providers/overview.md)
- [Permission Matrix](./providers/permission-matrix.md)
- [SSE Events](./providers/sse-events.md)
- [Troubleshooting](./providers/troubleshooting.md)

## Search Index

- [MCP Server](./search-index/mcp-server.md)
- [Overview](./search-index/overview.md)
- [Pipeline Integration](./search-index/pipeline-integration.md)
- [Search Index Module](./search-index/search-index-module.md)
- [Troubleshooting](./search-index/troubleshooting.md)

## Terminal Ui And Progress

- [Integration Reference](./terminal-ui-and-progress/integration-reference.md)
- [Output Management](./terminal-ui-and-progress/output-management.md)
- [Overview](./terminal-ui-and-progress/overview.md)
- [Progress Dashboard](./terminal-ui-and-progress/progress-dashboard.md)
- [Shared Types](./terminal-ui-and-progress/shared-types.md)

## Overview

- [Changelog](./changelog.md)

