import { assert } from "chai";
import {
  buildHttpResponse,
  convertToolDefinitionsToMcp,
  handleZoteroMcpHttpRequest,
  parseHttpRequest,
  type ZoteroMcpToolBridge,
} from "../src/modules/antigravity/ZoteroMcpHttpServer.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

describe("ZoteroMcpHttpServer protocol helpers", function () {
  const bridge: ZoteroMcpToolBridge = {
    listTools: () => [
      {
        name: "get_paper_metadata",
        description: "Get active paper metadata",
        inputSchema: { type: "object", properties: {} },
      },
    ],
    callTool: async (name, args) => {
      if (name === "get_paper_metadata") {
        return {
          text: `Metadata for ${String(args.itemKey || "active")}`,
          isError: false,
        };
      }
      return { text: "Unknown tool", isError: true };
    },
  };

  it("parses Content-Length and chunked UTF-8 HTTP requests", function () {
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "ping",
      text: "中文",
    });
    const bodyBytes = encoder.encode(body);
    const raw = encoder.encode(
      `POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer tok\r\nContent-Length: ${bodyBytes.length}\r\n\r\n${body}`,
    );

    // Partial request returns complete=false
    assert.isFalse(parseHttpRequest(raw.subarray(0, raw.length - 2)).complete);

    const parsed = parseHttpRequest(raw);
    assert.isTrue(parsed.complete);
    assert.equal(parsed.request?.method, "POST");
    assert.equal(parsed.request?.path, "/mcp");
    assert.equal(parsed.request?.headers.authorization, "Bearer tok");
    assert.equal(parsed.request?.body, body);

    // Chunked transfer encoding
    const chunkHex = bodyBytes.length.toString(16);
    const chunkedRaw = encoder.encode(
      `POST /mcp HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n${chunkHex}\r\n${body}\r\n0\r\n\r\n`,
    );
    const parsedChunked = parseHttpRequest(chunkedRaw);
    assert.isTrue(parsedChunked.complete);
    assert.equal(parsedChunked.request?.body, body);
  });

  it("enforces Bearer auth and handles MCP lifecycle and tools/call", async function () {
    const unauthorized = await handleZoteroMcpHttpRequest(
      {
        method: "POST",
        path: "/mcp",
        headers: { authorization: "Bearer wrong" },
        body: "{}",
      },
      "secret-token",
      bridge,
    );
    assert.equal(unauthorized.status, 401);

    const discover = await handleZoteroMcpHttpRequest(
      {
        method: "POST",
        path: "/mcp",
        headers: { authorization: "Bearer secret-token" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "server/discover",
        }),
      },
      "secret-token",
      bridge,
    );
    assert.equal(discover.status, 200);
    assert.deepEqual(JSON.parse(discover.body), {
      jsonrpc: "2.0",
      id: 1,
      result: {},
    });

    const init = await handleZoteroMcpHttpRequest(
      {
        method: "POST",
        path: "/mcp",
        headers: { authorization: "Bearer secret-token" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "initialize",
          params: { protocolVersion: "2025-11-25" },
        }),
      },
      "secret-token",
      bridge,
    );
    assert.equal(init.status, 200);
    assert.equal(JSON.parse(init.body).result.protocolVersion, "2025-11-25");

    const notif = await handleZoteroMcpHttpRequest(
      {
        method: "POST",
        path: "/mcp",
        headers: { authorization: "Bearer secret-token" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "notifications/initialized",
        }),
      },
      "secret-token",
      bridge,
    );
    assert.equal(notif.status, 202);

    const list = await handleZoteroMcpHttpRequest(
      {
        method: "POST",
        path: "/mcp",
        headers: { authorization: "Bearer secret-token" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
      },
      "secret-token",
      bridge,
    );
    assert.equal(JSON.parse(list.body).result.tools.length, 1);

    const call = await handleZoteroMcpHttpRequest(
      {
        method: "POST",
        path: "/mcp",
        headers: { authorization: "Bearer secret-token" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: {
            name: "get_paper_metadata",
            arguments: { itemKey: "PAPER9" },
          },
        }),
      },
      "secret-token",
      bridge,
    );
    const callBody = JSON.parse(call.body);
    assert.equal(callBody.result.isError, false);
    assert.equal(callBody.result.content[0].text, "Metadata for PAPER9");

    const wire = decoder.decode(buildHttpResponse(call));
    assert.include(wire, "HTTP/1.1 200 OK");
    assert.include(wire, "Connection: close");
  });

  it("annotates read-only Zotero MCP tools with readOnlyHint=true and write tools with readOnlyHint=false", function () {
    const tools = convertToolDefinitionsToMcp([
      {
        type: "function",
        function: {
          name: "get_full_text",
          description: "Read paper full text",
          parameters: { type: "object", properties: {} },
        },
      },
      {
        type: "function",
        function: {
          name: "create_note",
          description: "Create Zotero note",
          parameters: { type: "object", properties: {} },
        },
      },
      {
        type: "function",
        function: {
          name: "unlisted_tool",
          description: "Should be filtered out",
          parameters: { type: "object", properties: {} },
        },
      },
    ]);

    assert.equal(tools.length, 2);
    assert.deepEqual(tools[0].annotations, {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    });
    assert.deepEqual(tools[1].annotations, {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    });
  });
});
