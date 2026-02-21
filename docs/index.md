# src Documentation

Hem is an AI-powered documentation generator that scans a source codebase and
produces a complete, cross-referenced documentation site. Rather than restating
what code does at a surface level, Hem uses a two-phase approach: it first
discovers what questions the code raises — about integrations, failure modes,
operational concerns, and architectural decisions — then generates documentation
that answers those questions.

Hem is designed for developers and teams who want comprehensive, navigable
documentation without the manual effort of writing and maintaining it. A single
`hem` command triggers a multi-stage pipeline that discovers files, groups them
into coherent topics, explores each group with an AI agent, generates
documentation pages, and then refines the output through organization,
cross-referencing, and architectural synthesis. The result is a structured
documentation directory with an architecture overview, troubleshooting guides,
and inter-document navigation links.

The tool is distributed as an npm package with OpenCode bundled as a dependency,
so no global installation is required. Authentication supports OAuth, API keys,
environment variables, and free models from the OpenCode Zen catalog, with a
first-run onboarding flow that guides users through setup.

## Key concepts

- **Pipeline**: Hem's ten-phase execution sequence, from CLI parsing through
  file discovery, grouping, exploration, documentation generation, and four
  post-processing stages (organization, cross-references, architecture, index).
- **File group**: A cluster of related source files that are documented together
  as a single unit. Groups can be feature-vertical (files that implement a
  domain concept) or horizontal (files that share an architectural role).
- **Exploration findings**: Structured output from the exploration agent that
  captures questions, integrations, complexity signals, and cross-group
  dependencies discovered in source code.
- **Agent**: A named OpenCode session identity with scoped permissions. Hem
  configures seven agent types (explore, group, doc, org, xref, arch, index),
  each with distinct edit, bash, and webfetch access levels.
- **Graceful degradation**: Every pipeline phase except authentication is
  designed to fail without blocking subsequent phases. Failed groups produce
  degraded output rather than no output.
- **Decision queue**: The sequencing mechanism that prevents race conditions
  during parallel file reorganization by ensuring MERGE operations complete
  before their corresponding DELETE operations execute.
- **SessionTracker**: A centralized poll-based completion monitor that tracks
  all active OpenCode sessions and resolves individual promises when sessions
  complete.

## Reading guide

New to the project? Start with the
[Architecture Overview](./architecture.md), which provides a system-level
mental model of Hem's components, pipeline data flow, agent permission model,
and key design decisions with Mermaid diagrams.

From there, the documentation is organized into these areas:

- **File Discovery & Grouping** covers how Hem scans a source directory,
  classifies files as text or binary, and organizes them into coherent groups
  using either an LLM agent or a deterministic heuristic fallback.

- **Exploration & Documentation Generation** explains the core two-phase
  approach: the exploration agent discovers what questions source code raises,
  and the documentation agent generates pages that answer those questions.
  This section also covers the shared session infrastructure used by all agents.

- **Authentication & User Preferences** details the zero-friction onboarding
  system, including OAuth, API key, and free model paths, the Zen catalog
  integration, and preference persistence.

- **Parallel Worker Coordination** describes how large documentation sets
  trigger a multi-worker architecture with an arbiter coordinator, broadcast
  MCP messaging, and filesystem-watched operation sequencing.

- **Output & Navigation** covers the final pipeline stages that produce the
  architecture overview, index page, and table of contents.

- **Integrations** documents external dependencies including the OpenCode
  Session API and fast-glob.

- **Troubleshooting Guides** provide diagnosis and resolution steps for
  specific failure modes, from authentication errors and session timeouts to
  SSE disconnections and JSON parse failures.

- **Shared Types** defines the canonical data contracts (`FileInfo`,
  `FileGroup`, `ExplorationFindings`, and others) that flow between pipeline
  stages.

## Quick navigation

- [Architecture Overview](./architecture.md) — High-level system design and component interactions

## Authentication And Preferences

- [Authentication](./authentication-and-preferences/authentication.md)
- [Integrations](./authentication-and-preferences/integrations.md)
- [Overview](./authentication-and-preferences/overview.md)
- [Terminal UI](./authentication-and-preferences/terminal-ui.md)
- [Type Reference](./authentication-and-preferences/type-reference.md)

## Exploration And Documentation

- [Data Pipeline](./exploration-and-documentation/data-pipeline.md)
- [Documentation Agent](./exploration-and-documentation/documentation-agent.md)
- [Exploration Agent](./exploration-and-documentation/exploration-agent.md)
- [Overview](./exploration-and-documentation/overview.md)
- [Session Infrastructure](./exploration-and-documentation/session-infrastructure.md)

## Integrations

- [Fast Glob](./integrations/fast-glob.md)
- [OpenCode Session API](./integrations/opencode-session-api.md)

## Output And Navigation

- [Architecture Agent](./output-and-navigation/architecture-agent.md)
- [Index Agent](./output-and-navigation/index-agent.md)
- [Output Module](./output-and-navigation/output-module.md)
- [Overview](./output-and-navigation/overview.md)

## Parallel Coordination

- [Arbiter Agent](./parallel-coordination/arbiter-agent.md)
- [Broadcast MCP Server](./parallel-coordination/broadcast-mcp-server.md)
- [Decision Queue](./parallel-coordination/decision-queue.md)
- [Organization Agent](./parallel-coordination/organization-agent.md)
- [Overview](./parallel-coordination/overview.md)

## Troubleshooting Guides

- [Agent Failures And Fallbacks](./tsgs/agent-failures-and-fallbacks.md)
- [Auth Troubleshooting](./tsgs/auth-troubleshooting.md)
- [Authentication Failures During Sessions](./tsgs/authentication-failures-during-sessions.md)
- [Decision Queue Timeouts](./tsgs/decision-queue-timeouts.md)
- [File Discovery Issues](./tsgs/file-discovery-issues.md)
- [Filesystem And Path Safety](./tsgs/filesystem-and-path-safety.md)
- [Json Extraction And Parse Failures](./tsgs/json-extraction-and-parse-failures.md)
- [LLM Grouping Failures](./tsgs/llm-grouping-failures.md)
- [Session Timeout And Completion](./tsgs/session-timeout-and-completion.md)
- [SSE Stream Disconnection](./tsgs/sse-stream-disconnection.md)
- [Terminal UI Issues](./tsgs/terminal-ui-issues.md)
- [Worker Session Failures](./tsgs/worker-session-failures.md)
- [Zen Catalog Failures](./tsgs/zen-catalog-failures.md)

## Overview

- [File Discovery And Grouping](./file-discovery-and-grouping.md)
- [File Discovery](./file-discovery.md)
- [File Grouping](./file-grouping.md)
- [LLM Grouping Agent](./llm-grouping-agent.md)
- [Shared Types](./shared-types.md)

