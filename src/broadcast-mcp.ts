#!/usr/bin/env node

/**
 * Standalone stdio-based MCP server for inter-agent broadcast communication.
 *
 * Exposes a single tool: `broadcast({ message: string })`
 *
 * This server is intentionally minimal. The real broadcast relay logic lives
 * in the hemline orchestrator, which intercepts broadcast tool calls via SSE
 * events and relays messages to peer agent sessions using `promptAsync()`.
 *
 * The server simply returns `{ status: "sent" }` to satisfy the agent's tool
 * call — the orchestrator handles the actual message routing.
 *
 * Architecture:
 *   Agent calls broadcast() → MCP server returns "sent" →
 *   Orchestrator sees tool call in SSE → promptAsync() to all peers
 *
 * Registered in OpenCode via config.mcp as:
 *   { type: "local", command: ["node", "dist/broadcast-mcp.js"], enabled: true }
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod/v4";

const server = new McpServer({
  name: "hemline-broadcast",
  version: "1.0.0",
});

server.registerTool("broadcast", {
  description:
    "Broadcast a message to all other parallel organization workers. " +
    "Use this to communicate file renames, deletions, structural conventions, " +
    "and brief acknowledgements. Messages should be short and actionable.",
  inputSchema: {
    message: z
      .string()
      .describe(
        "The message to broadcast. Use structured prefixes: " +
          "RENAMED:, DELETED:, CONVENTION:, ACK:, SUGGESTION:",
      ),
  },
}, async ({ message }) => {
  // The actual relay is handled by the orchestrator via SSE interception.
  // This tool just needs to return success so the agent can continue.
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({ status: "sent", message }),
      },
    ],
  };
});

async function main(): Promise<void> {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // stdout is the MCP transport — use stderr for logging
  console.error("[hemline-broadcast] MCP server running on stdio");
}

main().catch((err) => {
  console.error("[hemline-broadcast] Fatal:", err);
  process.exit(1);
});
