import { describe, it, expect, vi, beforeAll } from "vitest";

/*
 * Tests for src/broadcast-mcp.ts
 *
 * The module under test is a standalone stdio MCP server with top-level side
 * effects (creates server, registers tool, calls main()). We mock the MCP SDK
 * so that importing the module captures all registrations and connections
 * without actually opening any stdio transports.
 *
 * vi.mock factories are hoisted, so we use vi.hoisted() to ensure mock
 * references are available at hoist time.
 */

// ── Mocks ───────────────────────────────────────────────────────────────

const {
  mockRegisterTool,
  mockConnect,
  MockMcpServer,
  mockTransportInstance,
  MockStdioServerTransport,
} = vi.hoisted(() => {
  const mockRegisterTool = vi.fn();
  const mockConnect = vi.fn().mockResolvedValue(undefined);
  const MockMcpServer = vi.fn().mockImplementation(function (this: unknown) {
    (this as Record<string, unknown>).registerTool = mockRegisterTool;
    (this as Record<string, unknown>).connect = mockConnect;
  });

  const mockTransportInstance = {};
  const MockStdioServerTransport = vi.fn().mockImplementation(function () {
    return mockTransportInstance;
  });

  return {
    mockRegisterTool,
    mockConnect,
    MockMcpServer,
    mockTransportInstance,
    MockStdioServerTransport,
  };
});

vi.mock("@modelcontextprotocol/sdk/server/mcp.js", () => ({
  McpServer: MockMcpServer,
}));

vi.mock("@modelcontextprotocol/sdk/server/stdio.js", () => ({
  StdioServerTransport: MockStdioServerTransport,
}));

// Suppress stderr logging from the module's console.error calls
vi.spyOn(console, "error").mockImplementation(() => {});

// Mock process.exit to prevent the test runner from exiting on error paths
vi.spyOn(process, "exit").mockImplementation(() => undefined as never);

// ── Import (triggers all side effects) ──────────────────────────────────

beforeAll(async () => {
  await import("../../src/broadcast-mcp.js");
});

// ── Tests ───────────────────────────────────────────────────────────────

describe("broadcast-mcp", () => {
  // ── Server initialization ─────────────────────────────────────────────

  describe("MCP server initialization", () => {
    it("should construct McpServer with correct name and version", () => {
      expect(MockMcpServer).toHaveBeenCalledOnce();
      expect(MockMcpServer).toHaveBeenCalledWith({
        name: "hemline-broadcast",
        version: "1.0.0",
      });
    });
  });

  // ── Tool registration ─────────────────────────────────────────────────

  describe("tool registration", () => {
    it("should register a tool named 'broadcast'", () => {
      expect(mockRegisterTool).toHaveBeenCalledOnce();
      expect(mockRegisterTool.mock.calls[0][0]).toBe("broadcast");
    });

    it("should include a description mentioning broadcast and workers", () => {
      const config = mockRegisterTool.mock.calls[0][1] as {
        description: string;
      };
      expect(config.description).toMatch(/broadcast/i);
      expect(config.description).toMatch(/workers/i);
    });

    it("should define an inputSchema with a 'message' zod string field", () => {
      const config = mockRegisterTool.mock.calls[0][1] as {
        inputSchema: Record<string, unknown>;
      };
      expect(config.inputSchema).toHaveProperty("message");

      // Zod v4 schemas expose a `_zod` property; verify it's a string schema
      const messageSchema = config.inputSchema.message as {
        _zod: { def: { type: string } };
      };
      expect(messageSchema._zod.def.type).toBe("string");
    });
  });

  // ── Tool handler ──────────────────────────────────────────────────────

  describe("tool handler", () => {
    it("should return status 'sent' with the original message", async () => {
      const handler = mockRegisterTool.mock.calls[0][2] as (input: {
        message: string;
      }) => Promise<{
        content: Array<{ type: string; text: string }>;
      }>;

      const result = await handler({ message: "RENAMED: a.md → b.md" });

      expect(result).toEqual({
        content: [
          {
            type: "text",
            text: JSON.stringify({
              status: "sent",
              message: "RENAMED: a.md → b.md",
            }),
          },
        ],
      });
    });

    it("should handle an empty message", async () => {
      const handler = mockRegisterTool.mock.calls[0][2] as (input: {
        message: string;
      }) => Promise<{
        content: Array<{ type: string; text: string }>;
      }>;

      const result = await handler({ message: "" });

      expect(result).toEqual({
        content: [
          {
            type: "text",
            text: JSON.stringify({ status: "sent", message: "" }),
          },
        ],
      });
    });
  });

  // ── Server connection ─────────────────────────────────────────────────

  describe("server connection", () => {
    it("should instantiate StdioServerTransport", () => {
      expect(MockStdioServerTransport).toHaveBeenCalledOnce();
    });

    it("should call connect with the transport instance", () => {
      expect(mockConnect).toHaveBeenCalledOnce();
      expect(mockConnect).toHaveBeenCalledWith(mockTransportInstance);
    });
  });
});
