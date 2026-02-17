# Research: hemline CLI

**Branch**: `001-hemline-cli` | **Date**: 2026-02-16
**Prerequisites**: [plan.md](./plan.md)

## Research 1: OpenCode SDK Session API

**Decision**: Use `createOpencode()` to start a headless server, then `client.session.create()` and `client.session.prompt()` for each documentation task.

**Rationale**:
- The SDK's `createOpencode()` starts both a server and a client in one call, returning `{ client, server }`
- `client.session.create({ body: { title } })` creates a new session, returns a `Session` object with an `id`
- `client.session.prompt({ path: { id }, body: { parts: [{ type: "text", text }] } })` sends a prompt and waits for the complete response
- The `config` option on `createOpencode()` accepts the full OpenCode config schema including `permission`, `model`, and all other settings
- Sessions are independent—one failing does not affect others
- The SDK supports structured output via `format: { type: "json_schema", schema }` which is useful for extracting structured documentation metadata

**Alternatives considered**:
- **Direct LLM API calls (OpenAI, Anthropic SDKs)**: Rejected because OpenCode already handles multi-provider auth, tool orchestration, and code reading. Using raw LLM APIs would mean reimplementing all of this.
- **AI SDK provider (`ai-sdk-provider-opencode-sdk`)**: This is a Vercel AI SDK adapter. Adds unnecessary abstraction for our use case—we don't need streaming, AI SDK's tool system, or its provider abstraction. Direct SDK usage is simpler.

## Research 2: OpenCode Permission System

**Decision**: Configure permissions via `createOpencode({ config: { permission: { edit: { "*": "deny", "<dest>/**": "allow" } } } })` to restrict all file modifications to the destination directory only.

**Rationale**:
- OpenCode's permission system supports granular object syntax with glob patterns
- The `edit` permission covers `edit`, `write`, `patch`, and `multiedit` actions—one rule covers all write operations
- Pattern evaluation uses last-matching-rule-wins, so `"*": "deny"` followed by `"<dest>/**": "allow"` correctly allows writes only to the destination
- `read` defaults to `"allow"` which is what we need (reading source files)
- `bash` should be set to `"allow"` since OpenCode's internal tools may need shell access for code analysis
- No interactive `"ask"` prompts—everything is either `"allow"` or `"deny"` since this is a non-interactive batch tool

**Alternatives considered**:
- **Operating system-level sandboxing**: Rejected. Over-engineered for this use case. The permission system is built into OpenCode and is the intended mechanism.
- **Post-hoc verification via `git diff`**: Still useful as a test/validation step, but not as the primary safety mechanism.

## Research 3: Vectra Local Vector Store

**Decision**: Use Vectra's `LocalIndex` for tracking documentation section embeddings to detect conceptual overlap during the deduplication phase. Use content-based hash vectors rather than LLM-generated embeddings.

**Rationale**:
- Vectra stores vectors on disk in a folder-based index and loads them into memory for sub-millisecond queries
- API: `new LocalIndex(path)`, `index.createIndex()`, `index.insertItem({ id, vector, metadata })`, `index.queryItems(vector, topK)`
- Vectra requires pre-computed embedding vectors—it does not generate embeddings itself
- For our use case, we don't need high-fidelity semantic embeddings. We need to detect when two documentation sections describe the same code entity (e.g., "UserService" explained in both the controller doc and the service doc)
- Simple approach: use TF-IDF vectors or content hash vectors built from entity names, function signatures, and key terms extracted during generation
- The LLM (via an OpenCode session) makes the final dedup decision—Vectra just narrows the candidate pairs

**Alternatives considered**:
- **Full LLM embeddings via OpenAI embedding API**: Rejected. Would require separate API key management, adds latency and cost. OpenCode SDK doesn't expose a raw embedding endpoint.
- **`@xenova/transformers` local embedding model**: Viable but adds ~200MB dependency for model weights. Overkill for entity-name-level dedup.
- **No vector store, pure LLM comparison**: Rejected. Doesn't scale for large codebases—comparing N² page pairs via LLM is too slow and expensive.
- **Skip dedup entirely**: Rejected. Duplicated explanations across pages is a key quality problem the spec identifies.

## Research 4: File Discovery and Grouping Strategy

**Decision**: Use `fast-glob` for file discovery with binary file detection via file extension and magic byte checking. Group files using directory structure analysis and naming convention matching.

**Rationale**:
- `fast-glob` supports all standard glob patterns, respects `.gitignore` via the `ignore` option, and handles large directory trees efficiently
- Binary detection: check file extension against a known list (`.png`, `.jpg`, `.wasm`, `.exe`, etc.) and read the first 8KB to detect null bytes
- Grouping heuristics:
  - **Directory-based**: files in the same directory are likely related (e.g., `src/user/controller.ts`, `src/user/service.ts` → "User" group)
  - **Name-based**: files sharing a common prefix/suffix pattern (e.g., `UserController`, `UserService`, `UserModel` → "User" vertical)
  - **Layer-based**: files matching common architectural layer patterns (e.g., `*.controller.ts`, `*.service.ts`, `*.repository.ts`)
- Each file group targets 2-5 related files to keep session prompts focused
- Files that don't fit any group get assigned to a "misc" catch-all group

**LLM-assisted grouping** (implemented):
- Primary grouping now uses an OpenCode LLM session (`GroupingAgent` in `src/agents/grouping-agent.ts`)
- Programmatic pre-analysis extracts import dependencies via regex (no AST needed) and file summaries (first 40 lines)
- LLM receives file summaries + dependency graph, returns strongly-typed JSON array of groups
- Files may appear in multiple groups for cohesive documentation; dedup phase handles overlap
- Heuristic grouping remains as automatic fallback if LLM fails

**Alternatives considered**:
- **`glob` (npm package)**: `fast-glob` is faster and has a cleaner API. The npm `glob` package works but is slower on large trees.

## Research 5: Commander.js CLI Design

**Decision**: Use Commander.js with three primary options: `-s/--source`, `-d/--destination`, `-f/--files`.

**Rationale**:
- Commander.js is the standard Node.js CLI framework with excellent TypeScript support
- Clean API: `program.option('-s, --source <path>', 'Source directory', './src')`
- Built-in help generation, version display, and error handling
- Options map directly to spec requirements (FR-001)

**Alternatives considered**:
- **yargs**: More features but heavier API. Commander.js is sufficient for 3 options.
- **meow**: Minimalist, but lacks built-in option validation.
- **No framework (process.argv)**: Too error-prone for a publishable CLI tool.

## Research 6: ESM Build and npm Publishing

**Decision**: TypeScript compiled to ESM via `tsc` with `"type": "module"` in `package.json`. Published to npm with a `bin` field pointing to the compiled entry point.

**Rationale**:
- Node.js 20+ has mature ESM support
- `"type": "module"` in `package.json` makes all `.js` files ESM by default
- `tsconfig.json`: `"module": "node16"`, `"target": "ES2022"`, `"moduleResolution": "node16"`
- `bin` field: `"hemline": "./dist/index.js"` with `#!/usr/bin/env node` shebang
- All dependencies (`@opencode-ai/sdk`, `commander`, `vectra`, `fast-glob`, `p-limit`) support ESM imports

**Alternatives considered**:
- **Bundler (esbuild, tsup)**: Could reduce install size by bundling dependencies, but adds build complexity. Standard `tsc` is simpler and sufficient for an npm CLI tool.
- **CommonJS**: Outdated. Several dependencies are ESM-only. ESM is the Node.js standard going forward.

## Research 7: Concurrency Control

**Decision**: Use `p-limit` for controlling parallel OpenCode session concurrency with a default limit of 5.

**Rationale**:
- `p-limit` is a tiny, well-tested library for limiting concurrent async operations
- Default of 5 concurrent sessions balances throughput with LLM API rate limits
- `Promise.allSettled()` ensures one session failure doesn't cancel others (spec FR-013)
- Progress tracking integrates naturally: each session reports its status change

**Alternatives considered**:
- **Manual semaphore**: More code, same result. `p-limit` is 50 lines and battle-tested.
- **Worker threads**: Overkill. The work is I/O-bound (waiting for LLM responses), not CPU-bound. A single event loop with concurrency limiting is optimal.
- **No concurrency limit**: Dangerous. Would hammer the LLM API and likely hit rate limits.
