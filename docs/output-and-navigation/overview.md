# Output & Navigation Documents

The Output & Navigation group is responsible for the final structural layer of
Hem's documentation output: the files that orient readers and tie all other
generated pages together. It produces three key artifacts:

1. **`architecture.md`** — A system-wide architecture overview synthesized from
   exploration findings across all file groups, with Mermaid diagrams.
2. **`index.md`** — The documentation landing page with a narrative introduction
   and an auto-generated table of contents linking every documentation page.
3. **Table of contents link list** — A programmatically generated, sectioned
   navigation structure that is either embedded inside the AI-generated
   `index.md` or used standalone as a procedural fallback.

## Why this group exists

After all per-group documentation has been generated, organized, and
cross-referenced, readers still need two things: a way to understand the
system as a whole (architecture overview) and a way to navigate the full
documentation set (index + TOC). This group provides both, running as the
final two post-processing stages in the pipeline.

## Components

| Component | Source file | Role |
|---|---|---|
| ArchitectureAgent | `src/agents/architecture-agent.ts` | LLM-driven agent that generates `architecture.md` |
| IndexAgent | `src/agents/index-agent.ts` | LLM-driven agent that generates `index.md` with a `<!-- TOC -->` placeholder |
| Output module | `src/output.ts` | Procedural utilities for path safety, file scanning, TOC generation, and directory management |

## Pipeline position and ordering

These components run at the end of the documentation pipeline in a strict
sequential order. Each stage completes before the next begins, and the pipeline
re-scans the destination directory between stages so each successive agent sees
the cumulative output of all prior stages.

```mermaid
sequenceDiagram
    participant Pipeline as index.ts Pipeline
    participant Disk as Destination Directory
    participant Org as OrganizationAgent
    participant Xref as CrossRefAgent
    participant Arch as ArchitectureAgent
    participant Idx as IndexAgent
    participant Output as output.ts (Procedural)

    Note over Pipeline: Step 10f
    Pipeline->>Org: Run organization
    Org->>Disk: Rename/restructure files
    Pipeline->>Disk: scanDocFiles() re-scan

    Note over Pipeline: Step 10g
    Pipeline->>Xref: Run cross-references
    Xref->>Disk: Add inter-doc links
    Pipeline->>Disk: scanDocFiles() re-scan

    Note over Pipeline: Step 10h
    Pipeline->>Arch: Run architecture overview
    Arch->>Disk: Write architecture.md
    Pipeline->>Disk: scanDocFiles() re-scan

    Note over Pipeline: Step 10i
    Pipeline->>Disk: scanDocFiles() for TOC
    Pipeline->>Idx: Run index page agent
    Idx->>Disk: Write index.md (with <!-- TOC -->)
    Pipeline->>Disk: Read back index.md
    Pipeline->>Output: generateTocLinkList()
    Pipeline->>Output: replaceTocPlaceholder()
    Pipeline->>Disk: Write final index.md
    alt IndexAgent fails
        Pipeline->>Output: generateTableOfContents() fallback
        Pipeline->>Disk: Write procedural index.md
    end

    Note over Pipeline: Step 10j
    Pipeline->>Output: removeEmptyDirs()
```

## Disk re-scanning between stages

The pipeline calls `scanDocFiles()` after each post-processing agent completes.
This is deliberate: since agents write files directly via the OpenCode edit tool
(not through return values), the only way to discover what changed is to
re-scan the destination directory. Each scan uses fast-glob with the `**/*.md`
pattern, `dot: false`, and `onlyFiles: true`, returning a sorted array of
relative paths.

The re-scan calls occur at these points in `src/index.ts`:

- **After organization** (line 479): Discovers renamed/restructured files
- **After cross-references** (line 507): Discovers any new files added
- **After architecture** (line 542): Discovers `architecture.md`
- **Before index generation** (line 562): Gets the final file list for TOC

Each scan filters out `index.md` and `architecture.md` from the `allDocFiles`
list passed to subsequent agents (these are structural files, not content files).
The TOC scan at step 10i does not apply this filter because the TOC needs to
know about `architecture.md` to create a quick navigation link.

## Related pages

- [Architecture Agent](./architecture-agent.md) — How the architecture overview
  is generated
- [Index Agent](./index-agent.md) — How the index page is generated and merged
  with procedural TOC
- [Output Module](./output-module.md) — Path safety, scanning, TOC generation,
  and cleanup utilities
- [Parallel Coordination](../parallel-coordination/overview.md) — The
  post-processing agent group including organization and cross-references
- [Session Utilities](../exploration-and-documentation/session-infrastructure.md) — The `SessionClient`,
  `SessionTracker`, and `promptAndWait()` infrastructure
- [Shared Types](../shared-types.md) — Core data contracts (`FileInfo`,
  `FileGroup`)
