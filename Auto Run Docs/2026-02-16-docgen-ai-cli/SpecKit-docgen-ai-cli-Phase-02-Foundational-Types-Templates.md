# Phase 02: Foundational Types & Templates

This phase creates the shared type definitions and documentation page templates that ALL subsequent user story implementations depend on. No feature work can begin until these are in place. The types define the data structures flowing through the entire pipeline (auth, discovery, grouping, planning, generation, dedup, output), and the templates define the standardized format for every generated documentation page.

## Spec Kit Context

- **Feature:** 001-docgen-ai-cli
- **Specification:** specs/001-docgen-ai-cli/spec.md
- **Plan:** specs/001-docgen-ai-cli/plan.md
- **Data Model:** specs/001-docgen-ai-cli/data-model.md (primary reference for all types)
- **CLI Contract:** specs/001-docgen-ai-cli/contracts/cli-interface.md

## Tasks

- [x] T006 [P] Define all TypeScript interfaces in `src/types.ts`. *(Completed: All 17 interfaces defined per data-model.md. Compiles cleanly. 29 unit tests passing.)* Read `specs/001-docgen-ai-cli/data-model.md` for the complete data model. Create the following interfaces with ALL fields as specified in the data model: `CLIOptions` (with fields: source, destination, files, concurrency, model, apiKey, command, authAction, authTarget — see data-model.md lines 266-279), `AuthState` (hasCredentials, connectedProviders, activeModel, isFirstRun — lines 10-17), `ConnectedProvider` (id, name, authMethod — lines 25-29), `ModelSelection` (providerID, modelID — lines 37-40), `UserPreferences` (model, agreedToFreeModelTerms, lastUsedAt — lines 48-52), `FreeModelInfo` (id, name, providerID, dataRetention, retentionNote — lines 62-68), `FileInfo` (path, absolutePath, extension, size, isBinary — lines 78-84), `FileGroup` (id, label, type, files, directory — lines 98-103), `DocumentationPlan` (title, groups, hierarchy, totalFiles — lines 117-121), `PlannedTopic` (id, title, group, outputPath, level, dependsOn — lines 129-136), `HierarchyNode` (id, label, children, outputPath — lines 144-148), `DocumentationPage` (topicId, title, content, outputPath, sections, relatedFiles, crossReferences, status, error — lines 158-167), `PageSection` (id, heading, content, concepts, vectorId — lines 175-181), `CrossReference` (fromPageId, toPageId, concept, anchor — lines 189-194), `GenerationSession` (sessionId, topicId, status, startedAt, completedAt, retryCount, error — lines 202-210), `GenerationContext` (projectName, allGroups, completedPages, template — lines 218-223), `ProgressState` (phase, modelLabel, totalFiles, binaryFilesSkipped, totalGroups, featureGroups, layerGroups, totalPages, groupStatuses, dedupResult, indexFiles, completedSessions, failedSessions, startedAt, completedAt, warnings — lines 231-248), `GroupStatus` (topicId, outputPath, label, status — lines 256-261). Verify the file compiles with `npx tsc --noEmit`.

- [x] T007 [P] Implement documentation page templates in `src/templates.ts`. Create a `getPageTemplate()` function that returns a template string containing all required sections per FR-016 and `specs/001-docgen-ai-cli/contracts/cli-interface.md` lines 67-89. The template must include sections for: Title (as H1), Overview (brief description), Related Files (bullet list with paths and descriptions), Detailed Explanation (in-depth code explanation), Usage Examples (TypeScript code blocks), and Cross-References (links to related pages). Also create a `formatPageFromTemplate(data: { title: string; overview: string; relatedFiles: Array<{path: string; description: string}>; explanation: string; examples: string; crossReferences: Array<{title: string; path: string; description: string}> }): string` function that fills in the template with actual data and returns valid Markdown. Verify the file compiles with `npx tsc --noEmit`. *(Completed: Both functions implemented with PageTemplateData interface. Compiles cleanly. 26 unit tests passing.)*

## Completion

- [ ] Verify all types are importable from `src/types.ts` by creating a temporary test import in another file and running `npx tsc --noEmit`
- [ ] Verify `getPageTemplate()` returns a string containing all six section headers (Overview, Related Files, Detailed Explanation, Usage Examples, Cross-References) and `formatPageFromTemplate()` produces valid Markdown
