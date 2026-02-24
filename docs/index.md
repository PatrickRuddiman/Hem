# hem Documentation

Hem is an AI-powered documentation generator that produces a complete, cross-referenced documentation site from any source code directory. It solves the two persistent failure modes of manual documentation: it never gets written, or it becomes stale. Hem treats documentation as a derived artifact -- generated from source on demand, with no human authoring required.

A single `npx hem` invocation scans your codebase, clusters related files into coherent topics, and orchestrates multiple LLM-powered agents to explore the code, generate Markdown pages, eliminate redundancy, inject cross-references, synthesize an architecture overview, and produce a navigable index. The result is a documentation site that reflects the current state of the code, not what someone remembered to write down months ago.

Hem is designed for software engineers and teams who want accurate, up-to-date project documentation without the maintenance burden. It supports any codebase -- TypeScript, Rust, Python, Go, and more -- and works with multiple LLM providers through OAuth, API keys, or free models via the OpenCode Zen catalog.

## Key concepts

- **Pipeline**: Hem runs an eight-phase sequential pipeline: discovery, grouping, exploration, documentation, organization, cross-referencing, architecture overview, and indexing. Each phase feeds typed data into the next.
- **Agents**: Specialized LLM-powered sessions (e.g., `hem-explore`, `hem-doc`, `hem-org`) that perform specific tasks with least-privilege permissions. Agents write files directly to disk via the OpenCode edit tool.
- **File groups**: Source files are clustered into semantic groups -- either feature verticals (files that implement a single feature end-to-end) or architectural layers (files that share a structural role, like all route handlers). Each group becomes one or more documentation pages.
- **Exploration findings**: Structured JSON output from the exploration phase that captures questions the code raises, integrations it depends on, complexity signals, and cross-group dependencies. These findings drive the documentation phase.
- **Streaming gates**: Exploration and documentation overlap per group. A group's documentation agent launches as soon as its exploration completes, rather than waiting for all explorations to finish.
- **Arbiter**: A lightweight coordinator agent that issues structured decisions (MERGE, DELETE, UPDATE-LINKS) to parallel organization workers without editing files itself. Used when the project produces more than 8 documentation files.
- **Decision queue**: A race-condition prevention mechanism that sequences MERGE and DELETE operations during parallel organization, using filesystem watchers with timeout fallbacks.

## Reading guide

**New to the project?** Start with the [Architecture Overview](./architecture.md), which describes the full eight-phase pipeline, the permission model, data flow, error handling strategy, and all major design decisions.

The documentation is organized into four sections, each covering a major subsystem:

- **File Discovery & Grouping** covers how Hem scans source directories, classifies files, and clusters them into documentation topics using either LLM-powered semantic analysis or a deterministic heuristic fallback.
- **Exploration & Documentation Generation** explains the two-phase LLM pipeline at Hem's core: read-only exploration agents that discover what the code does, followed by writing agents that produce Markdown documentation with cross-group awareness.
- **Inter-Agent Communication & Broadcast** documents the parallel organization architecture, including the arbiter coordination pattern, MCP broadcast relay, message routing rules, and the decision queue that prevents race conditions.
- **Terminal UI & Progress Reporting** describes the Ink-based real-time dashboard, the non-TTY fallback for CI environments, output path safety, table-of-contents generation, and the shared type system.

## Quick navigation

- [Architecture Overview](./architecture.md) — High-level system design and component interactions

## Discovery And Grouping

- [File Discovery](./discovery-and-grouping/file-discovery.md)
- [Heuristic Grouping](./discovery-and-grouping/heuristic-grouping.md)
- [Integrations](./discovery-and-grouping/integrations.md)
- [LLM Grouping Agent](./discovery-and-grouping/llm-grouping-agent.md)
- [Overview](./discovery-and-grouping/overview.md)
- [Shared Types](./discovery-and-grouping/shared-types.md)

## Exploration And Documentation

- [Documentation Agent](./exploration-and-documentation/documentation-agent.md)
- [Exploration Agent](./exploration-and-documentation/exploration-agent.md)
- [Overview](./exploration-and-documentation/overview.md)
- [Session Management](./exploration-and-documentation/session-management.md)

## Inter Agent Communication

- [Arbiter Agent](./inter-agent-communication/arbiter-agent.md)
- [Broadcast MCP Server](./inter-agent-communication/broadcast-mcp-server.md)
- [Decision Queue](./inter-agent-communication/decision-queue.md)
- [Index Agent](./inter-agent-communication/index-agent.md)
- [Message Routing](./inter-agent-communication/message-routing.md)
- [Organization Agent](./inter-agent-communication/organization-agent.md)
- [Overview](./inter-agent-communication/overview.md)
- [Troubleshooting](./inter-agent-communication/troubleshooting.md)

## Terminal Ui And Progress

- [Integration Reference](./terminal-ui-and-progress/integration-reference.md)
- [Output Management](./terminal-ui-and-progress/output-management.md)
- [Overview](./terminal-ui-and-progress/overview.md)
- [Progress Dashboard](./terminal-ui-and-progress/progress-dashboard.md)
- [Shared Types](./terminal-ui-and-progress/shared-types.md)

