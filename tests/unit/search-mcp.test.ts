import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SearchIndex } from "../../src/search-index.js";
import { createSearchMcpServer } from "../../src/search-mcp.js";

/*
 * Tests for src/search-mcp.ts
 *
 * Wires the MCP server up to an in-memory transport, then exercises the
 * registered tools via a real MCP client. Validates tool registration,
 * input schema enforcement, and forwarding to the SearchIndex.
 */

async function connectClient(index: SearchIndex): Promise<Client> {
  const server = createSearchMcpServer(index);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);

  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(clientTransport);
  return client;
}

describe("search-mcp — createSearchMcpServer", () => {
  let dir: string;
  let index: SearchIndex;
  let client: Client | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "hem-mcp-test-"));
    index = SearchIndex.open(join(dir, "search-index.db"));
  });

  afterEach(async () => {
    if (client) {
      await client.close();
      client = undefined;
    }
    index.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("registers search_docs and get_docs_for_source tools", async () => {
    client = await connectClient(index);

    const tools = await client.listTools();
    const names = tools.tools.map((t) => t.name);
    expect(names).toContain("search_docs");
    expect(names).toContain("get_docs_for_source");
  });

  it("search_docs returns matching docs as JSON-encoded text", async () => {
    index.upsertDoc("auth/login.md", "# Login\nDescribes the OAuth authentication flow.");
    index.upsertDoc("user/profile.md", "# Profile\nUser settings and preferences.");

    client = await connectClient(index);
    const result = await client.callTool({
      name: "search_docs",
      arguments: { query: "authentication oauth" },
    });

    const content = result.content as Array<{ type: string; text: string }>;
    expect(content).toHaveLength(1);
    expect(content[0]!.type).toBe("text");
    const payload = JSON.parse(content[0]!.text) as {
      results: Array<{ path: string; snippet: string }>;
    };
    expect(payload.results).toHaveLength(1);
    expect(payload.results[0]!.path).toBe("auth/login.md");
  });

  it("search_docs returns empty results when nothing matches", async () => {
    index.upsertDoc("auth/login.md", "# Login\nOAuth flow.");

    client = await connectClient(index);
    const result = await client.callTool({
      name: "search_docs",
      arguments: { query: "kubernetes deployment" },
    });

    const content = result.content as Array<{ type: string; text: string }>;
    const payload = JSON.parse(content[0]!.text) as { results: unknown[] };
    expect(payload.results).toEqual([]);
  });

  it("search_docs honours the limit argument", async () => {
    for (let i = 0; i < 8; i++) {
      index.upsertDoc(`doc-${i}.md`, `Content about authentication number ${i}`);
    }

    client = await connectClient(index);
    const result = await client.callTool({
      name: "search_docs",
      arguments: { query: "authentication", limit: 3 },
    });

    const content = result.content as Array<{ type: string; text: string }>;
    const payload = JSON.parse(content[0]!.text) as { results: unknown[] };
    expect(payload.results).toHaveLength(3);
  });

  it("search_docs returns isError when limit exceeds the schema maximum", async () => {
    client = await connectClient(index);

    const result = await client.callTool({
      name: "search_docs",
      arguments: { query: "anything", limit: 100 },
    });

    expect(result.isError).toBe(true);
    const content = result.content as Array<{ type: string; text: string }>;
    expect(content[0]!.text).toMatch(/<=\s*20/);
  });

  it("get_docs_for_source returns the registered doc paths", async () => {
    index.upsertDoc("auth/overview.md", "doc content");
    index.upsertDoc("auth/api-keys.md", "doc content");
    index.setSourceMappings("auth/overview.md", ["src/auth/login.ts"]);
    index.setSourceMappings("auth/api-keys.md", ["src/auth/login.ts"]);

    client = await connectClient(index);
    const result = await client.callTool({
      name: "get_docs_for_source",
      arguments: { source_path: "src/auth/login.ts" },
    });

    const content = result.content as Array<{ type: string; text: string }>;
    const payload = JSON.parse(content[0]!.text) as { doc_paths: string[] };
    expect(payload.doc_paths.sort()).toEqual([
      "auth/api-keys.md",
      "auth/overview.md",
    ]);
  });

  it("get_docs_for_source returns an empty array when no docs cover the source", async () => {
    client = await connectClient(index);
    const result = await client.callTool({
      name: "get_docs_for_source",
      arguments: { source_path: "src/unknown/file.ts" },
    });

    const content = result.content as Array<{ type: string; text: string }>;
    const payload = JSON.parse(content[0]!.text) as { doc_paths: string[] };
    expect(payload.doc_paths).toEqual([]);
  });
});
