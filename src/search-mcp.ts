#!/usr/bin/env node

/**
 * Standalone stdio-based MCP server exposing the Hem doc search index.
 *
 * Exposes two tools:
 *   - `search_docs({ query, limit? })` — FTS5 keyword search over indexed docs
 *   - `get_docs_for_source({ source_path })` — find docs covering a source file
 *
 * Receives the SQLite DB path as the first CLI argument:
 *   node dist/search-mcp.js /path/to/.hem/search-index.db
 *
 * Opens the DB in read-only mode. Multiple agent processes may connect
 * simultaneously; SQLite WAL mode handles concurrent reads safely.
 *
 * Registered in OpenCode via config.mcp as:
 *   { type: "local", command: ["node", "dist/search-mcp.js", dbPath], enabled: true }
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { fileURLToPath } from "node:url";
import { z } from "zod/v4";
import { SearchIndex } from "./search-index.js";

/**
 * Build the hem-search MCP server bound to the given SearchIndex.
 * Exported for tests; the CLI bootstrap below wires it up to a stdio
 * transport with a real read-only SQLite-backed index.
 */
export function createSearchMcpServer(index: SearchIndex): McpServer {
  const server = new McpServer({
    name: "hem-search",
    version: "1.0.0",
  });

  server.registerTool("search_docs", {
    description:
      "Search existing documentation files by keyword. Returns the most relevant " +
      "docs with short snippets. Use this before creating or updating a doc to find " +
      "existing coverage. Example: search_docs({ query: 'authentication session token' })",
    inputSchema: {
      query: z.string().describe("Search terms — keywords, phrases, or topic names"),
      limit: z
        .number()
        .int()
        .min(1)
        .max(20)
        .optional()
        .describe("Maximum results to return (default 5, max 20)"),
    },
  }, ({ query, limit }) => {
    const results = index.search(query, limit ?? 5);
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({ results }),
        },
      ],
    };
  });

  server.registerTool("get_docs_for_source", {
    description:
      "Find documentation files that cover a given source code file. " +
      "Useful for checking whether a source file is already documented. " +
      "Example: get_docs_for_source({ source_path: 'src/auth/login.ts' })",
    inputSchema: {
      source_path: z
        .string()
        .describe("Relative path to the source file, e.g. 'src/auth/login.ts'"),
    },
  }, ({ source_path }) => {
    const doc_paths = index.getDocsForSource(source_path);
    return {
      content: [
        {
          type: "text" as const,
          text: JSON.stringify({ doc_paths }),
        },
      ],
    };
  });

  return server;
}

async function main(): Promise<void> {
  const dbPath = process.argv[2];
  if (!dbPath) {
    console.error("[hem-search] Usage: node search-mcp.js <dbPath>");
    process.exit(1);
  }

  const index = SearchIndex.open(dbPath, /* readonly */ true);
  const server = createSearchMcpServer(index);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("[hem-search] MCP server running on stdio");
}

// Only auto-run when invoked directly (not when imported by tests).
const isDirectRun =
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === process.argv[1];

if (isDirectRun) {
  main().catch((err) => {
    console.error("[hem-search] Fatal:", err);
    process.exit(1);
  });
}
