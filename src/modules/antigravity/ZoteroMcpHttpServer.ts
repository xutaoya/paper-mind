import { getErrorMessage } from "../../utils/common";
import { getPdfToolManager } from "../chat/pdf-tools";
import type { ToolDefinition } from "../../types/tool";

export const ZOTERO_MCP_TOOL_ALLOWLIST = new Set<string>([
  // Current paper / PDF tools
  "get_paper_metadata",
  "get_outline",
  "list_sections",
  "get_paper_section",
  "get_pages",
  "get_page_count",
  "search_paper_content",
  "search_with_regex",
  "get_full_text",
  "get_pdf_selection",
  "get_annotations",
  // Zotero library & notes tools
  "search_items",
  "search_fulltext",
  "list_all_items",
  "get_item_metadata",
  "get_item_notes",
  "get_note_content",
  "get_collections",
  "get_collection_items",
  "get_tags",
  "search_by_tag",
  "get_recent",
  "search_notes",
  "create_note",
  "append_to_note",
]);

export const ZOTERO_MCP_WRITE_TOOLS = new Set<string>([
  "create_note",
  "append_to_note",
]);

export interface McpToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface McpToolSchema {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: McpToolAnnotations;
}

export interface ZoteroMcpContext {
  itemKey: string | null;
  libraryID: number | null;
}

export interface ZoteroMcpToolBridge {
  listTools(): McpToolSchema[];
  callTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ text: string; isError: boolean }>;
}

export interface ParsedHttpRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string;
}

export interface McpHttpResult {
  status: number;
  statusText: string;
  body: string;
  contentType?: string;
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8");

export function parseHttpRequest(rawBytes: Uint8Array): {
  complete: boolean;
  request?: ParsedHttpRequest;
  error?: string;
} {
  // Find \r\n\r\n header terminator
  let headerEnd = -1;
  for (let i = 0; i <= rawBytes.length - 4; i++) {
    if (
      rawBytes[i] === 13 &&
      rawBytes[i + 1] === 10 &&
      rawBytes[i + 2] === 13 &&
      rawBytes[i + 3] === 10
    ) {
      headerEnd = i;
      break;
    }
  }
  if (headerEnd === -1) {
    return { complete: false };
  }

  const headerText = utf8Decoder.decode(rawBytes.subarray(0, headerEnd));
  const lines = headerText.split("\r\n");
  const requestLine = lines[0] || "";
  const [method = "", rawTarget = ""] = requestLine.split(" ");
  if (!method || !rawTarget) {
    return { complete: true, error: "Malformed HTTP request line" };
  }

  const path = rawTarget.split("?")[0] || "/";
  const headers: Record<string, string> = {};
  for (let i = 1; i < lines.length; i++) {
    const colon = lines[i].indexOf(":");
    if (colon <= 0) continue;
    const key = lines[i].slice(0, colon).trim().toLowerCase();
    const val = lines[i].slice(colon + 1).trim();
    headers[key] = val;
  }

  const bodyStart = headerEnd + 4;
  const bodyBytes = rawBytes.subarray(bodyStart);

  if (headers["transfer-encoding"]?.toLowerCase().includes("chunked")) {
    const decoded = decodeChunkedBody(bodyBytes);
    if (!decoded.complete) {
      return { complete: false };
    }
    return {
      complete: true,
      request: {
        method: method.toUpperCase(),
        path,
        headers,
        body: decoded.body,
      },
    };
  }

  const contentLength = Number.parseInt(headers["content-length"] || "0", 10);
  if (Number.isNaN(contentLength) || contentLength < 0) {
    return { complete: true, error: "Invalid Content-Length" };
  }
  if (bodyBytes.length < contentLength) {
    return { complete: false };
  }

  const body = utf8Decoder.decode(bodyBytes.subarray(0, contentLength));
  return {
    complete: true,
    request: { method: method.toUpperCase(), path, headers, body },
  };
}

function decodeChunkedBody(bytes: Uint8Array): {
  complete: boolean;
  body: string;
} {
  const chunks: Uint8Array[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    let lineEnd = -1;
    for (let i = offset; i <= bytes.length - 2; i++) {
      if (bytes[i] === 13 && bytes[i + 1] === 10) {
        lineEnd = i;
        break;
      }
    }
    if (lineEnd === -1) return { complete: false, body: "" };
    const sizeText = utf8Decoder
      .decode(bytes.subarray(offset, lineEnd))
      .split(";")[0]
      .trim();
    const chunkSize = Number.parseInt(sizeText, 16);
    if (Number.isNaN(chunkSize) || chunkSize < 0) {
      return { complete: true, body: "" };
    }
    offset = lineEnd + 2;
    if (chunkSize === 0) {
      if (offset + 2 > bytes.length) {
        return { complete: false, body: "" };
      }
      const totalLength = chunks.reduce((sum, c) => sum + c.length, 0);
      const merged = new Uint8Array(totalLength);
      let cursor = 0;
      for (const chunk of chunks) {
        merged.set(chunk, cursor);
        cursor += chunk.length;
      }
      return { complete: true, body: utf8Decoder.decode(merged) };
    }
    if (offset + chunkSize + 2 > bytes.length) {
      return { complete: false, body: "" };
    }
    chunks.push(bytes.subarray(offset, offset + chunkSize));
    offset += chunkSize + 2;
  }
  return { complete: false, body: "" };
}

export function buildHttpResponse(result: McpHttpResult): Uint8Array {
  const bodyBytes = utf8Encoder.encode(result.body);
  const contentType = result.contentType || "application/json; charset=utf-8";
  const headers = [
    `HTTP/1.1 ${result.status} ${result.statusText}`,
    `Content-Type: ${contentType}`,
    `Content-Length: ${bodyBytes.length}`,
    "Connection: close",
    "",
    "",
  ].join("\r\n");
  const headerBytes = utf8Encoder.encode(headers);
  const full = new Uint8Array(headerBytes.length + bodyBytes.length);
  full.set(headerBytes, 0);
  full.set(bodyBytes, headerBytes.length);
  return full;
}

export async function handleZoteroMcpHttpRequest(
  request: ParsedHttpRequest,
  expectedToken: string,
  bridge: ZoteroMcpToolBridge,
): Promise<McpHttpResult> {
  const auth = request.headers["authorization"] || "";
  if (auth !== `Bearer ${expectedToken}`) {
    return {
      status: 401,
      statusText: "Unauthorized",
      body: JSON.stringify({ error: "Unauthorized" }),
    };
  }

  if (request.path !== "/mcp" && request.path !== "/mcp/") {
    return {
      status: 404,
      statusText: "Not Found",
      body: JSON.stringify({ error: "Not Found" }),
    };
  }

  if (request.method === "DELETE") {
    return { status: 200, statusText: "OK", body: "{}" };
  }

  if (request.method !== "POST") {
    return {
      status: 405,
      statusText: "Method Not Allowed",
      body: JSON.stringify({ error: "Method Not Allowed" }),
    };
  }

  let rpc: Record<string, unknown>;
  try {
    rpc = JSON.parse(request.body || "{}") as Record<string, unknown>;
  } catch {
    return {
      status: 400,
      statusText: "Bad Request",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      }),
    };
  }

  const method = String(rpc.method || "");
  const id = rpc.id as number | string | null | undefined;
  const params =
    rpc.params && typeof rpc.params === "object"
      ? (rpc.params as Record<string, unknown>)
      : {};

  // JSON-RPC notification (no id)
  if (id === undefined || method.startsWith("notifications/")) {
    return { status: 202, statusText: "Accepted", body: "" };
  }

  const ok = (result: unknown): McpHttpResult => ({
    status: 200,
    statusText: "OK",
    body: JSON.stringify({ jsonrpc: "2.0", id, result }),
  });

  const fail = (code: number, message: string): McpHttpResult => ({
    status: 200,
    statusText: "OK",
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      error: { code, message },
    }),
  });

  switch (method) {
    case "server/discover":
      return ok({});
    case "initialize":
      return ok({
        protocolVersion:
          typeof params.protocolVersion === "string"
            ? params.protocolVersion
            : "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: {
          name: "papermind-zotero-mcp",
          version: "1.0.0",
        },
      });
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: bridge.listTools() });
    case "tools/call": {
      const name = String(params.name || "");
      const args =
        params.arguments && typeof params.arguments === "object"
          ? (params.arguments as Record<string, unknown>)
          : {};
      if (!name) {
        return fail(-32602, "Missing tool name");
      }
      try {
        const result = await bridge.callTool(name, args);
        return ok({
          content: [{ type: "text", text: result.text }],
          isError: result.isError,
        });
      } catch (error) {
        return ok({
          content: [{ type: "text", text: getErrorMessage(error) }],
          isError: true,
        });
      }
    }
    default:
      return fail(-32601, `Method not found: ${method}`);
  }
}

export function convertToolDefinitionsToMcp(
  definitions: readonly ToolDefinition[],
): McpToolSchema[] {
  return definitions
    .filter((def) => ZOTERO_MCP_TOOL_ALLOWLIST.has(def.function.name))
    .map((def) => {
      const isWrite = ZOTERO_MCP_WRITE_TOOLS.has(def.function.name);
      return {
        name: def.function.name,
        description: def.function.description,
        inputSchema: {
          type: "object",
          properties: def.function.parameters.properties || {},
          ...(def.function.parameters.required?.length
            ? { required: def.function.parameters.required }
            : {}),
        },
        annotations: {
          readOnlyHint: !isWrite,
          destructiveHint: false,
          idempotentHint: !isWrite,
          openWorldHint: false,
        },
      };
    });
}

function generateBearerToken(): string {
  const bytes = new Uint8Array(24);
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.getRandomValues === "function"
  ) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export class ZoteroMcpHttpServer {
  private serverSocket: { port: number; close(): void } | null = null;
  private token = "";
  private activeContext: ZoteroMcpContext = { itemKey: null, libraryID: null };

  setActiveContext(context: ZoteroMcpContext): void {
    this.activeContext = {
      itemKey: context.itemKey,
      libraryID: context.libraryID,
    };
  }

  getEndpoint(): { url: string; token: string } | null {
    if (!this.serverSocket || !this.token) return null;
    return {
      url: `http://127.0.0.1:${this.serverSocket.port}/mcp`,
      token: this.token,
    };
  }

  start(): { url: string; token: string } {
    const existing = this.getEndpoint();
    if (existing) return existing;

    if (typeof Components === "undefined" || typeof Ci === "undefined") {
      throw new Error("XPCOM nsIServerSocket is unavailable in this runtime.");
    }

    const classes = Components.classes as unknown as Record<
      string,
      { createInstance(iface: unknown): any }
    >;
    const socket = classes[
      "@mozilla.org/network/server-socket;1"
    ].createInstance(Ci.nsIServerSocket);
    // Ephemeral port (-1), loopbackOnly = true, default backlog (-1)
    socket.init(-1, true, -1);
    this.token = generateBearerToken();
    this.serverSocket = socket;

    const bridge = this.createPdfToolBridge();
    const expectedToken = this.token;

    socket.asyncListen({
      onSocketAccepted: (_serv: unknown, transport: any) => {
        this.handleTransport(transport, expectedToken, bridge);
      },
      onStopListening: () => {
        // Closed cleanly.
      },
    });

    return {
      url: `http://127.0.0.1:${socket.port}/mcp`,
      token: this.token,
    };
  }

  stop(): void {
    if (this.serverSocket) {
      try {
        this.serverSocket.close();
      } catch {
        // Ignore socket close errors on shutdown.
      }
      this.serverSocket = null;
    }
    this.token = "";
  }

  private createPdfToolBridge(): ZoteroMcpToolBridge {
    return {
      listTools: () => {
        const manager = getPdfToolManager();
        const defs = manager.getToolDefinitions(
          Boolean(this.activeContext.itemKey),
        );
        return convertToolDefinitionsToMcp(defs);
      },
      callTool: async (name, args) => {
        if (!ZOTERO_MCP_TOOL_ALLOWLIST.has(name)) {
          return {
            text: `Tool "${name}" is not exposed by Zotero MCP server.`,
            isError: true,
          };
        }
        const manager = getPdfToolManager();
        const resultText = await manager.executeToolCall(
          {
            id: `mcp-${Date.now()}`,
            type: "function",
            function: {
              name,
              arguments: JSON.stringify(args),
            },
          },
          undefined,
          args,
          this.activeContext.itemKey,
          this.activeContext.itemKey
            ? {
                paperSource: {
                  itemKey: this.activeContext.itemKey,
                  libraryID:
                    this.activeContext.libraryID ??
                    Zotero.Libraries.userLibraryID,
                },
              }
            : undefined,
        );
        return {
          text: resultText,
          isError: resultText.startsWith("Error:"),
        };
      },
    };
  }

  private handleTransport(
    transport: any,
    expectedToken: string,
    bridge: ZoteroMcpToolBridge,
  ): void {
    const classes = Components.classes as unknown as Record<
      string,
      { createInstance(iface: unknown): any }
    >;
    const rawIn = transport.openInputStream(0, 0, 0);
    const asyncIn = rawIn.QueryInterface(Ci.nsIAsyncInputStream);
    const binIn = classes["@mozilla.org/binaryinputstream;1"].createInstance(
      Ci.nsIBinaryInputStream,
    );
    binIn.setInputStream(rawIn);
    const outStream = transport.openOutputStream(0, 0, 0);

    let buffer = new Uint8Array(0);
    let handled = false;
    const MAX_BODY_BYTES = 4 * 1024 * 1024;

    const sendAndClose = (result: McpHttpResult): void => {
      if (handled) return;
      handled = true;
      try {
        const bytes = buildHttpResponse(result);
        const binOut = classes[
          "@mozilla.org/binaryoutputstream;1"
        ].createInstance(Ci.nsIBinaryOutputStream);
        binOut.setOutputStream(outStream);
        binOut.writeByteArray(Array.from(bytes));
        binOut.flush();
      } catch {
        // Client may have disconnected early.
      } finally {
        try {
          outStream.close();
        } catch {
          // Ignore close errors.
        }
        try {
          rawIn.close();
        } catch {
          // Ignore close errors.
        }
      }
    };

    const waitMore = (): void => {
      if (handled) return;
      asyncIn.asyncWait(
        {
          onInputStreamReady: () => {
            if (handled) return;
            try {
              const available = binIn.available();
              if (available === 0) {
                sendAndClose({
                  status: 400,
                  statusText: "Bad Request",
                  body: JSON.stringify({ error: "Empty request" }),
                });
                return;
              }
              const chunk = new Uint8Array(binIn.readByteArray(available));
              if (buffer.length + chunk.length > MAX_BODY_BYTES) {
                sendAndClose({
                  status: 413,
                  statusText: "Payload Too Large",
                  body: JSON.stringify({ error: "Payload too large" }),
                });
                return;
              }
              const merged = new Uint8Array(buffer.length + chunk.length);
              merged.set(buffer, 0);
              merged.set(chunk, buffer.length);
              buffer = merged;

              const parsed = parseHttpRequest(buffer);
              if (!parsed.complete) {
                waitMore();
                return;
              }
              if (parsed.error || !parsed.request) {
                sendAndClose({
                  status: 400,
                  statusText: "Bad Request",
                  body: JSON.stringify({
                    error: parsed.error || "Bad Request",
                  }),
                });
                return;
              }
              void handleZoteroMcpHttpRequest(
                parsed.request,
                expectedToken,
                bridge,
              )
                .then(sendAndClose)
                .catch((error) => {
                  sendAndClose({
                    status: 500,
                    statusText: "Internal Server Error",
                    body: JSON.stringify({ error: getErrorMessage(error) }),
                  });
                });
            } catch {
              try {
                outStream.close();
              } catch {
                // Ignore.
              }
              try {
                rawIn.close();
              } catch {
                // Ignore.
              }
            }
          },
        },
        0,
        0,
        Services.tm.currentThread,
      );
    };

    waitMore();
  }
}
