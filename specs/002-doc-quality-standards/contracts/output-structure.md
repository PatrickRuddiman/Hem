# Output Structure Contract

**Branch**: `002-doc-quality-standards` | **Date**: 2026-02-17
**Source Files**: `src/output.ts`, `src/planner.ts`

## Purpose

Defines the documentation output directory structure produced by hemline, including the new TSG folder, revised hierarchy, and file naming conventions.

This contract implements FR-003 (overview page), FR-005 (TSG folder with bidirectional links), FR-016 (revised template structure), and FR-018 (document structure as first-class concern).

## Output Directory Structure

Given `--destination ./docs`, hemline produces:

```
docs/
├── index.md                          # Table of contents with full navigation
├── architecture.md                   # Architecture overview with Mermaid diagrams
├── topic-index.md                    # Alphabetical concept/topic index
├── features/                         # Feature vertical documentation
│   ├── user.md                       #   WHAT/WHY/HOW for user feature
│   ├── order.md                      #   WHAT/WHY/HOW for order feature
│   └── product.md                    #   WHAT/WHY/HOW for product feature
├── layers/                           # Architectural layer documentation
│   ├── controllers.md                #   WHAT/WHY/HOW for controllers layer
│   ├── services.md                   #   WHAT/WHY/HOW for services layer
│   └── repositories.md              #   WHAT/WHY/HOW for repositories layer
└── tsgs/                             # Troubleshooting guides (NEW)
    ├── database-connectivity.md      #   Symptoms, diagnosis, commands, resolution
    ├── authentication-failures.md
    └── deployment-issues.md
```

The exact files vary based on the source codebase. The structure above is illustrative.

## Required Files

Every hemline run MUST produce these files:

| File | Description | Agent |
|------|-------------|-------|
| `index.md` | Table of contents linking to all pages | Output module |
| `architecture.md` | Architecture overview with WHAT/WHY and diagrams | ArchitectureAgent |
| `topic-index.md` | Alphabetical concept index | Output module |

## Conditional Files

These files are produced based on what the codebase contains:

| Directory | Contents | When Created |
|-----------|----------|--------------|
| `features/` | Feature-level documentation pages | When vertical file groups exist |
| `layers/` | Layer-level documentation pages | When horizontal file groups exist |
| `tsgs/` | Troubleshooting guides | When integrations or complex systems are detected in exploration |

## TSG Folder Convention

### Naming

TSG files are named after the problem domain they address, not after the feature that triggers them:

- `database-connectivity.md` (not `user-database.md`)
- `authentication-failures.md` (not `auth-module-tsg.md`)
- `deployment-issues.md` (not `ci-cd-tsg.md`)

### Bidirectional Linking (FR-005)

Every TSG page MUST be linked from at least one feature/layer page, and every TSG page MUST link back to its related feature/layer pages:

**Feature page → TSG link** (in the "Troubleshooting" section):
```markdown
## Troubleshooting

- [Database Connectivity Issues](../tsgs/database-connectivity.md) — diagnosing
  connection pool exhaustion and timeout errors
- [Authentication Failures](../tsgs/authentication-failures.md) — JWT
  validation and token refresh issues
```

**TSG page → Feature link** (in the "Related Documentation" section):
```markdown
## Related Documentation

- [User Feature](../features/user.md) — the feature that uses this database
  connection
- [Services Layer](../layers/services.md) — service layer database patterns
```

### TSG Content Rules

TSG pages follow different rules than feature/layer pages:

| Rule | Feature/Layer Pages | TSG Pages |
|------|---------------------|-----------|
| Verbatim source code | PROHIBITED | PROHIBITED |
| Operational commands | PROHIBITED | ALLOWED |
| Diagnostic queries | PROHIBITED | ALLOWED |
| Shell scripts | PROHIBITED | ALLOWED |
| Configuration snippets | Reference by path | May include if operational |

Example of allowed TSG code block:
```markdown
### Check database connectivity

```bash
# Test connection to the primary database
psql -h $DB_HOST -U $DB_USER -d $DB_NAME -c "SELECT 1"

# Check connection pool status
curl -s http://localhost:3000/health/db | jq .pool
```
```

## index.md Structure

```markdown
# {Project Name} Documentation

## Overview

{One-paragraph description of the project — WHAT and WHY}

## Architecture

- [Architecture Overview](./architecture.md) — system topology, data flows,
  and infrastructure diagrams

## Features

- [User](./features/user.md) — user registration, authentication, and session
  management
- [Order](./features/order.md) — order processing and fulfillment
- [Product](./features/product.md) — product catalog and inventory

## Architecture Layers

- [Controllers](./layers/controllers.md) — HTTP request handling and routing
- [Services](./layers/services.md) — business logic and domain operations
- [Repositories](./layers/repositories.md) — data access and persistence

## Troubleshooting Guides

- [Database Connectivity](./tsgs/database-connectivity.md) — connection pool,
  timeouts, and failover
- [Authentication Failures](./tsgs/authentication-failures.md) — JWT, OAuth,
  and session issues
```

## topic-index.md Structure

The topic index is an alphabetical list of key concepts, entities, and terms found across all documentation pages, with links to where they are discussed:

```markdown
# Topic Index

## A

- **Application Insights** — [Architecture Overview](./architecture.md#monitoring),
  [User Feature](./features/user.md#telemetry)
- **Authentication** — [User Feature](./features/user.md#authentication),
  [Authentication Failures TSG](./tsgs/authentication-failures.md)

## C

- **Connection Pool** — [Services Layer](./layers/services.md#database),
  [Database Connectivity TSG](./tsgs/database-connectivity.md)
```

## File Naming Convention

| Type | Pattern | Example |
|------|---------|---------|
| Feature doc | `features/{feature-name}.md` | `features/user.md` |
| Layer doc | `layers/{layer-name}.md` | `layers/services.md` |
| TSG | `tsgs/{problem-domain}.md` | `tsgs/database-connectivity.md` |
| Architecture | `architecture.md` | (always top-level) |
| Index | `index.md` | (always top-level) |
| Topic index | `topic-index.md` | (always top-level) |

All names are kebab-cased lowercase.
