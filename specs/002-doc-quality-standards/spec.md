# Feature Specification: Documentation Quality Standards & Agent Prompt System

**Feature Branch**: `002-doc-quality-standards`  
**Created**: 2026-02-17  
**Status**: Draft  
**Input**: User description: "Define documentation quality standards that inform hemline's agent prompts to OpenCode. Agents should produce documentation that answers the questions code asks, follows a structured hierarchy, avoids inline source code, merges with existing docs, follows Google's style guide, includes rich diagrams for complex relationships, documents style/brand guidelines, and prioritizes readable structure."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Agent generates documentation that answers questions the code asks (Priority: P1)

When hemline generates documentation for a codebase, the agent prompts must instruct the LLM to go beyond surface-level descriptions of what code does. For each service, dependency, or integration found in the source, the documentation must anticipate and answer the operational and conceptual questions a reader would naturally ask. For example, if the code registers an Application Insights integration, the resulting documentation should not just note its existence — it should address where the data is stored, how to query it, how to access the dashboard, and what common queries are useful for the application's data output.

**Why this priority**: This is the core differentiator — documentation that merely restates what the code already says is redundant. Documentation that answers the *next* questions a reader would ask is genuinely valuable.

**Independent Test**: Can be tested by running hemline against a project with known integrations (e.g., a project that uses a secrets manager and a telemetry service) and verifying the output documentation addresses operational questions beyond basic "this is configured here."

**Acceptance Scenarios**:

1. **Given** source code that calls `AddApplicationInsights()`, **When** hemline generates documentation for that module, **Then** the output addresses how to access the telemetry dashboard, how to query data, and common useful queries specific to the application — not just "Application Insights is configured."
2. **Given** source code that integrates a secrets management service, **When** hemline generates documentation, **Then** the output addresses how to access the secrets dashboard, how to rotate SPECIFIC /secrets, and the operational lifecycle — not just "secrets are managed by X."
3. **Given** source code with a database connection, **When** hemline generates documentation, **Then** the output addresses how to access the database, how backups work, and how to troubleshoot connectivity — not just the connection string location.

---

### User Story 2 - Agent produces well-structured documentation hierarchy (Priority: P1)

Hemline must produce documentation with a deliberate, human-readable structure. There must always be a general overview page that conveys the WHAT and WHY of the application. Sub-sections (features, layers, modules) must convey the WHAT, WHY, and HOW for their specific scope. Troubleshooting guides (TSGs) must be organized in their own folder with links from their related feature pages.

**Why this priority**: Without structure, documentation becomes a wall of text that no one navigates. Structure is what makes docs usable for human readers scanning for answers.

**Independent Test**: Can be tested by running hemline on any project and verifying the output directory contains an overview page, organized sub-folders, and a TSGs folder with bidirectional links to feature docs.

**Acceptance Scenarios**:

1. **Given** a codebase with multiple features, **When** hemline generates documentation, **Then** the output includes a top-level overview page that explains WHAT the application is and WHY it exists.
2. **Given** a generated documentation set, **When** a reader navigates to a feature sub-section, **Then** the page covers WHAT the feature does, WHY it exists, and HOW it works.
3. **Given** a feature that could benefit from troubleshooting guidance, **When** hemline generates documentation, **Then** TSGs are placed in a dedicated `tsgs/` folder and linked from the relevant feature page.

---

### User Story 3 - Agent never embeds source code verbatim in documentation (Priority: P1)

Documentation must never contain verbatim copies of source code from the project. It may link to source files by path, but must not include inline code snippets from `src/` or equivalent directories, because source code changes frequently and embedded snippets become stale. The one exception is TSGs, which may include operational commands, queries, or scripts that a reader would copy-paste to diagnose or fix an issue.

**Why this priority**: Stale code in docs is worse than no docs — it actively misleads. This rule prevents the most common documentation rot vector.

**Independent Test**: Can be tested by scanning hemline's output for fenced code blocks and verifying none contain verbatim copies of project source files. TSG pages may contain command/query code blocks.

**Acceptance Scenarios**:

1. **Given** a project with TypeScript source files, **When** hemline generates feature documentation, **Then** no fenced code block contains a verbatim copy of any source file's contents.
2. **Given** documentation references a source file, **When** the reference appears in generated output, **Then** it is a file path link (e.g., `src/orchestrator.ts`) rather than an inline code listing.
3. **Given** a TSG document, **When** it includes commands, queries, or diagnostic scripts, **Then** those operational code blocks are permitted.

---

### User Story 4 - Agent merges with and updates existing documentation (Priority: P2)

When documentation already exists in the destination directory, hemline must not blindly overwrite it. The agent must read existing docs, assess their accuracy and completeness against the current codebase, and merge new information in. Deprecated features should be marked or removed, partial human-written docs should be revised or left as-is if adequate, and new content should be woven into the existing structure cohesively.

**Why this priority**: Users who already have partial or human-written documentation need hemline to enhance, not replace. Overwriting existing docs destroys institutional knowledge.

**Independent Test**: Can be tested by running hemline against a project with pre-existing documentation and verifying the output preserves accurate existing content, updates stale content, and adds new sections without duplication.

**Acceptance Scenarios**:

1. **Given** existing documentation that accurately describes a feature, **When** hemline runs, **Then** the existing content is preserved (possibly reformatted to match the style guide) rather than replaced with LLM-generated content.
2. **Given** existing documentation that describes a deprecated feature, **When** hemline runs and the feature no longer exists in code, **Then** the documentation is updated to reflect the deprecation or removed.
3. **Given** a human-written doc with partial coverage, **When** hemline runs, **Then** new sections are added to fill gaps while preserving the human-written portions that are still accurate.

---

### User Story 5 - Agent follows the Google documentation style guide (Priority: P2)

All generated documentation must follow the [Google Markdown style guide](https://google.github.io/styleguide/docguide/style.html). This includes: ATX-style headings, a single H1, informative link titles, proper list formatting with 4-space nesting, preference for Markdown over HTML, document layout (title, introduction, TOC, topics), and the "minimum viable documentation" and "better is better than best" philosophies.

**Why this priority**: Consistency in style makes docs readable and maintainable. The Google style guide is a well-known, comprehensive standard that eliminates style debates.

**Independent Test**: Can be tested by linting hemline's output against the Google style guide rules (ATX headings, single H1, informative links, no HTML, proper list nesting).

**Acceptance Scenarios**:

1. **Given** hemline generates documentation, **When** the output is inspected, **Then** all headings use ATX style (`#` syntax), there is exactly one H1 per page, and subsequent headings are H2 or deeper.
2. **Given** hemline generates documentation with links, **When** the links are inspected, **Then** they use informative titles (not "click here" or "link") and short paths where possible.
3. **Given** hemline generates documentation, **When** the formatting is inspected, **Then** lists use consistent 4-space indentation for nesting and no HTML tags are used where Markdown suffices.

---

### User Story 6 - Agent generates rich diagrams for complex relationships (Priority: P2)

When the codebase involves complex relationships — cloud infrastructure, database schemas, multi-service architectures, data flows — the generated documentation must include rich diagrams. Diagrams should use a text-based format (Mermaid) so they render in Markdown viewers and remain version-controllable. Every diagram must be accompanied by a prose description.

**Why this priority**: Complex systems cannot be understood from prose alone. Diagrams dramatically improve comprehension of infrastructure, data flows, and system interactions.

**Independent Test**: Can be tested by running hemline against a project with database models and multi-service architecture, then verifying the output contains Mermaid diagrams with accompanying descriptions.

**Acceptance Scenarios**:

1. **Given** a codebase with database entity definitions, **When** hemline generates documentation, **Then** the output includes an entity-relationship diagram showing tables and their relationships.
2. **Given** a multi-service architecture, **When** hemline generates an architecture overview, **Then** the output includes a system flow diagram showing service interactions.
3. **Given** cloud infrastructure configuration in the codebase, **When** hemline generates documentation, **Then** the output includes an infrastructure diagram showing resource topology.
4. **Given** any diagram in the documentation, **When** a reader encounters it, **Then** the diagram is accompanied by a prose description explaining what it depicts.

---

### User Story 7 - Agent documents style guides and brand guidelines when present (Priority: P3)

If the codebase contains style guides, brand guidelines, design tokens, or similar artifacts, the generated documentation must identify and document them. This includes coding style guides, UI/UX brand guidelines, design system documentation, or any standards files.

**Why this priority**: Style and brand guidelines are often scattered or undocumented. Surfacing them in the documentation set makes them discoverable and enforceable.

**Independent Test**: Can be tested by running hemline against a project that contains a `.editorconfig`, `stylelint` config, brand assets folder, or design tokens file, and verifying the output documents their existence and purpose.

**Acceptance Scenarios**:

1. **Given** a codebase with a coding style configuration (e.g., linter configs, `.editorconfig`), **When** hemline generates documentation, **Then** the output includes a section documenting the coding standards and how to comply with them.
2. **Given** a codebase with brand/design assets, **When** hemline generates documentation, **Then** the output documents the brand guidelines, color palettes, typography, or design tokens found.

---

### User Story 8 - Agent prompts use tools efficiently without passing entire file bodies (Priority: P1)

Since OpenCode is a code agent with tool access (file reading, globbing, grepping), agent prompts must not pass entire file contents in the prompt body. Instead, agents should instruct OpenCode to use its tools to read specific files, search for patterns, and explore the codebase on demand. Read-only exploration agents should launch in plan mode to prevent accidental writes.

**Why this priority**: Passing entire files in prompts wastes context window, limits the number of files that can be analyzed, and prevents the agent from doing deeper exploration. Tool-based exploration scales to larger codebases and allows the agent to follow leads (answering the questions the code asks).

**Independent Test**: Can be tested by inspecting the agent prompt code to verify prompts instruct the agent to use tools rather than embedding file contents, and that read-only agents specify plan mode.

**Acceptance Scenarios**:

1. **Given** the DocumentationAgent prompt, **When** it instructs OpenCode, **Then** it directs the agent to read files via tools rather than embedding full file contents in the prompt.
2. **Given** an exploration-only agent (e.g., one that discovers what questions the code asks), **When** it is created, **Then** it launches in plan mode (read-only) to prevent accidental modifications.
3. **Given** a documentation generation session, **When** the agent needs information from a file, **Then** it uses targeted tool calls (read specific lines, grep for patterns) rather than receiving the entire file upfront.

---

### Edge Cases

- What happens when the target codebase has zero existing documentation? The system should generate a complete documentation set from scratch with the full structure (overview, features, TSGs folder).
- What happens when existing documentation contradicts the current codebase? The agent should favor the codebase as the source of truth and update the documentation, noting the change.
- What happens when the codebase has no complex infrastructure to diagram? The diagram requirement should be applied only when complexity warrants it; simple projects should not have empty or forced diagrams.
- What happens when a file is too large for a single tool read? The agent should use targeted reads (specific line ranges) and grep to extract relevant sections rather than attempting to read the entire file.
- What happens when the codebase contains no style guides or brand guidelines? The documentation should simply omit the style/brand section rather than generating a placeholder.
- What happens when TSG content requires code but it is unclear whether it is operational code vs. source code? The rule is: commands, queries, and scripts a reader would execute to diagnose or fix an issue are permitted. Verbatim application source code is not.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: The system MUST define a documentation quality standard that all agent prompts reference, encoding the 8 principles (answer the questions, structure, no verbatim source code, cohesive merging, style guide, diagrams, brand docs, readable structure).
- **FR-002**: Agent prompts MUST instruct the LLM to identify services, integrations, and dependencies in source code and generate documentation that answers the operational and conceptual questions those integrations raise — not just describe their existence.
- **FR-003**: The system MUST produce a top-level overview page for every documentation set that conveys the WHAT and WHY of the application.
- **FR-004**: Feature and module documentation pages MUST convey the WHAT, WHY, and HOW for their specific scope.
- **FR-005**: Troubleshooting guides MUST be organized in a dedicated `tsgs/` folder with bidirectional links from related feature pages.
- **FR-006**: Agent prompts MUST explicitly prohibit embedding verbatim project source code in documentation output, with the exception of operational commands, queries, and diagnostic scripts in TSGs.
- **FR-007**: Documentation pages MUST reference source files by path link rather than inline code listing.
- **FR-008**: When documentation already exists in the destination, the system MUST instruct the agent to read, assess, and merge with existing content rather than overwrite.
- **FR-009**: The agent MUST preserve existing documentation that is accurate, update content that is stale or incorrect, and add new sections to fill gaps.
- **FR-010**: All generated documentation MUST follow the Google Markdown style guide (ATX headings, single H1, informative link titles, 4-space list nesting, Markdown over HTML, proper document layout).
- **FR-011**: When the codebase contains complex relationships (database schemas, multi-service architecture, cloud infrastructure, data flows), the agent MUST generate Mermaid diagrams accompanied by prose descriptions.
- **FR-012**: When the codebase contains style guides, brand guidelines, or design system artifacts, the agent MUST document them in the output.
- **FR-013**: Agent prompts MUST instruct OpenCode to use its tools (file read, glob, grep) to explore the codebase rather than receiving entire file contents in the prompt body.
- **FR-014**: Read-only exploration agents MUST launch in plan mode to prevent accidental modifications.
- **FR-015**: The system MUST support creating new agents, updating existing agent prompts, or removing agents that are no longer needed as part of this feature's implementation.
- **FR-016**: The documentation page template MUST be revised to reflect the new quality standards (removing the Usage Examples code block section, adding diagram placeholders for complex topics, adding TSG link sections).
- **FR-017**: The architecture overview agent MUST generate system-level diagrams (service topology, data flow) in addition to prose descriptions.
- **FR-018**: Document structure MUST be prioritized as a first-class concern — heading hierarchy, section ordering, and navigation flow must be explicitly addressed in agent prompts.

### Key Entities

- **Quality Standard**: The codified set of 8 documentation principles that all agent prompts reference. Defines what "good documentation" means for hemline.
- **Agent Prompt**: The instruction text sent to an OpenCode session that guides the LLM's documentation generation behavior. Each agent class (Documentation, Architecture, Grouping, Deduplication) has its own prompt.
- **Documentation Page**: A single Markdown file in the output documentation set, generated by an agent according to the quality standard and page template.
- **Troubleshooting Guide (TSG)**: A specialized documentation page focused on diagnosing and resolving issues, permitted to contain operational code (commands, queries), organized in a dedicated folder.
- **Exploration Agent**: A read-only agent that uses tools to investigate the codebase and discover what questions the code asks, launched in plan mode to prevent writes.

## Assumptions

- OpenCode's tool system supports file read, glob, and grep operations that agents can invoke during a session.
- OpenCode supports a "plan mode" for read-only sessions that prevents file modifications.
- Mermaid diagram syntax is supported by the Markdown rendering environments where the output documentation will be consumed.
- The Google Markdown style guide at https://google.github.io/styleguide/docguide/style.html represents a stable, well-understood standard that does not require hemline to implement automated linting — agent prompt instructions are sufficient to enforce it.
- The existing 4-agent architecture (Grouping, Documentation, Architecture, Deduplication) may be expanded with new agents (e.g., an Exploration agent) or have existing agents significantly modified.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: For any integration or service call found in source code, the generated documentation addresses at least 3 operational questions beyond "it is configured" (e.g., how to access, how to query, how to troubleshoot).
- **SC-002**: Every documentation set includes a top-level overview page that a non-technical stakeholder can read to understand what the application does and why it exists.
- **SC-003**: Zero instances of verbatim project source code appear in generated feature documentation (TSG operational code blocks excluded).
- **SC-004**: When run against a project with existing documentation, at least 80% of accurate existing content is preserved and stale content is updated rather than duplicated.
- **SC-005**: Generated documentation passes a manual review against the Google style guide's core rules (ATX headings, single H1, informative links, proper list nesting, no unnecessary HTML).
- **SC-006**: Complex system architectures (3+ interacting services or 5+ database tables) produce at least one Mermaid diagram with accompanying prose description.
- **SC-007**: Agent prompts reference tool usage instructions rather than embedding full file contents, reducing prompt token usage by at least 50% compared to the current approach for projects with more than 20 source files.
- **SC-008**: All readers can navigate from any feature page to related TSGs and back within 2 clicks (one link hop each direction).
