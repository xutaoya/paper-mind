import { assert } from "chai";
import { AntigravityAcpClient } from "../src/modules/antigravity/AntigravityAcpClient.ts";
import type {
  ProcessSpawner,
  SpawnProcessOptions,
  SpawnedProcess,
} from "../src/modules/antigravity/AntigravityTypes.ts";

class FakeAcpProcess implements SpawnedProcess {
  readonly sent: Array<Record<string, unknown>> = [];
  private stdoutListeners: Array<(line: string) => void> = [];
  private stderrListeners: Array<(line: string) => void> = [];
  private resolveWait!: (value: { exitCode: number }) => void;
  private waitPromise: Promise<{ exitCode: number }>;
  killed = false;

  constructor(
    private readonly onMessage: (
      msg: Record<string, unknown>,
      emit: (payload: Record<string, unknown>) => void,
    ) => void,
  ) {
    this.waitPromise = new Promise((resolve) => {
      this.resolveWait = resolve;
    });
  }

  emitStdout(payload: Record<string, unknown>): void {
    const line = JSON.stringify(payload);
    for (const listener of this.stdoutListeners) listener(line);
  }

  async writeStdin(text: string): Promise<void> {
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      this.sent.push(parsed);
      this.onMessage(parsed, (payload) => this.emitStdout(payload));
    }
  }

  async closeStdin(): Promise<void> {
    return undefined;
  }

  onStdoutLine(listener: (line: string) => void): void {
    this.stdoutListeners.push(listener);
  }

  onStderrLine(listener: (line: string) => void): void {
    this.stderrListeners.push(listener);
  }

  async kill(): Promise<void> {
    this.killed = true;
    this.resolveWait({ exitCode: 0 });
  }

  wait(): Promise<{ exitCode: number }> {
    return this.waitPromise;
  }
}

describe("AntigravityAcpClient", function () {
  it("performs initialize, session/new with MCP, set_model, streaming prompt, and permission round-trip", async function () {
    let spawnedArgs: string[] = [];
    let permissionResponse: Record<string, unknown> | null = null;
    let fakeProc!: FakeAcpProcess;

    const spawner: ProcessSpawner = async (opts: SpawnProcessOptions) => {
      spawnedArgs = opts.arguments;
      fakeProc = new FakeAcpProcess((msg, emit) => {
        if (msg.method === "initialize") {
          emit({
            jsonrpc: "2.0",
            id: msg.id,
            result: { protocolVersion: 1 },
          });
        } else if (msg.method === "session/new") {
          emit({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              sessionId: "acp-sess-1",
              models: {
                currentModelId: "gemini-4-neon-high",
                availableModels: [
                  { modelId: "gemini-4-neon-high", name: "Gemini 4 Neon" },
                ],
              },
              _meta: {
                antigravity: { tier: { name: "Google AI Pro" } },
              },
            },
          });
        } else if (msg.method === "session/set_model") {
          emit({ jsonrpc: "2.0", id: msg.id, result: {} });
        } else if (msg.method === "session/prompt") {
          const promptId = msg.id;
          queueMicrotask(() => {
            emit({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId: "acp-sess-1",
                update: {
                  sessionUpdate: "agent_thought_chunk",
                  content: { type: "text", text: "Checking paper..." },
                },
              },
            });
            emit({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId: "acp-sess-1",
                update: {
                  sessionUpdate: "tool_call",
                  toolCallId: "tc-1",
                  title: "get_paper_metadata",
                  status: "in_progress",
                  rawInput: { itemKey: "ABC123" },
                },
              },
            });
            emit({
              jsonrpc: "2.0",
              id: 99,
              method: "session/request_permission",
              params: {
                sessionId: "acp-sess-1",
                toolCall: { toolCallId: "tc-1", title: "create_note" },
                options: [
                  { optionId: "allow_once", name: "Allow", kind: "allow_once" },
                  { optionId: "deny", name: "Deny", kind: "reject_once" },
                ],
              },
            });
            setTimeout(() => {
              emit({
                jsonrpc: "2.0",
                method: "session/update",
                params: {
                  sessionId: "acp-sess-1",
                  update: {
                    sessionUpdate: "tool_call_update",
                    toolCallId: "tc-1",
                    status: "completed",
                    content: [{ type: "text", text: "Title: Attention" }],
                  },
                },
              });
              emit({
                jsonrpc: "2.0",
                method: "session/update",
                params: {
                  sessionId: "acp-sess-1",
                  update: {
                    sessionUpdate: "agent_message_chunk",
                    content: { type: "text", text: "Summary: OK" },
                  },
                },
              });
              emit({
                jsonrpc: "2.0",
                id: promptId,
                result: {
                  stopReason: "end_turn",
                  usage: {
                    inputTokens: 100,
                    outputTokens: 20,
                    totalTokens: 120,
                  },
                },
              });
            }, 10);
          });
        } else if (msg.id === 99 && msg.result) {
          permissionResponse = msg.result as Record<string, unknown>;
        }
      });
      return fakeProc;
    };

    const client = new AntigravityAcpClient({
      binaryPath: "/usr/local/bin/agy",
      sandbox: true,
      spawner,
    });

    const session = await client.createSession({
      cwd: "/tmp/papermind-ws",
      mcpServers: [
        {
          type: "http",
          name: "zotero-papermind",
          url: "http://127.0.0.1:43210/mcp",
          headers: [{ name: "Authorization", value: "Bearer secret" }],
        },
      ],
    });
    assert.deepEqual(spawnedArgs, ["acp", "--sandbox"]);
    assert.equal(session.sessionId, "acp-sess-1");
    assert.equal(session.tierName, "Google AI Pro");

    await client.setModel(session.sessionId, "gemini-4-neon-high");

    const thoughts: string[] = [];
    const chunks: string[] = [];
    const tools: string[] = [];
    const result = await client.prompt(
      session.sessionId,
      [{ type: "text", text: "Summarize this paper" }],
      {
        onThinkingDelta: (t) => thoughts.push(t),
        onTextDelta: (t) => chunks.push(t),
        onToolCall: (tc) => tools.push(`start:${tc.toolCallId}:${tc.title}`),
        onToolCallUpdate: (tc) =>
          tools.push(`update:${tc.toolCallId}:${tc.status}:${tc.content}`),
        onPermissionRequest: async (req) => ({
          outcome: "selected",
          optionId: req.options[0].optionId,
        }),
      },
    );

    assert.equal(result.stopReason, "end_turn");
    assert.equal(thoughts.join(""), "Checking paper...");
    assert.equal(chunks.join(""), "Summary: OK");
    assert.deepEqual(tools, [
      "start:tc-1:get_paper_metadata",
      "update:tc-1:completed:Title: Attention",
    ]);
    assert.deepEqual(permissionResponse, {
      outcome: { outcome: "selected", optionId: "allow_once" },
    });

    await client.dispose();
    assert.isTrue(fakeProc.killed);
  });

  it("sends session/cancel notification when abortSignal fires", async function () {
    let fakeProc!: FakeAcpProcess;
    const spawner: ProcessSpawner = async () => {
      fakeProc = new FakeAcpProcess((msg, emit) => {
        if (msg.method === "initialize") {
          emit({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
        } else if (msg.method === "session/new") {
          emit({
            jsonrpc: "2.0",
            id: msg.id,
            result: { sessionId: "acp-cancel-1" },
          });
        } else if (msg.method === "session/cancel") {
          const promptReq = fakeProc.sent.find(
            (m) => m.method === "session/prompt",
          );
          if (promptReq) {
            emit({
              jsonrpc: "2.0",
              id: promptReq.id,
              result: { stopReason: "cancelled" },
            });
          }
        }
      });
      return fakeProc;
    };

    const client = new AntigravityAcpClient({
      binaryPath: "/usr/local/bin/agy",
      spawner,
    });
    const session = await client.createSession({ cwd: "/tmp/ws" });
    const controller = new AbortController();
    const promptPromise = client.prompt(
      session.sessionId,
      [{ type: "text", text: "Long task" }],
      {},
      controller.signal,
    );
    // Allow session/prompt to be dispatched before cancelling mid-flight
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort();
    const res = await promptPromise;
    assert.equal(res.stopReason, "cancelled");
    assert.isTrue(fakeProc.sent.some((m) => m.method === "session/cancel"));
    await client.dispose();
  });

  it("parses ACP plan session/update notifications and normalizes entry statuses", async function () {
    const spawner: ProcessSpawner = async () =>
      new FakeAcpProcess((msg, emit) => {
        if (msg.method === "initialize") {
          emit({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
        } else if (msg.method === "session/new") {
          emit({
            jsonrpc: "2.0",
            id: msg.id,
            result: { sessionId: "acp-plan-1" },
          });
        } else if (msg.method === "session/prompt") {
          queueMicrotask(() => {
            emit({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId: "acp-plan-1",
                update: {
                  sessionUpdate: "plan",
                  entries: [
                    {
                      content: "Inspect paper metadata",
                      status: "done",
                      priority: "high",
                    },
                    {
                      title: "Read methods section",
                      status: "running",
                      priority: "medium",
                    },
                    {
                      content: "Summarize key findings",
                      status: "pending",
                    },
                    {
                      content: "Optional check",
                      status: "skipped",
                    },
                  ],
                },
              },
            });
            emit({
              jsonrpc: "2.0",
              id: msg.id,
              result: { stopReason: "end_turn" },
            });
          });
        }
      });

    const client = new AntigravityAcpClient({
      binaryPath: "/usr/local/bin/agy",
      spawner,
    });
    const session = await client.createSession({ cwd: "/tmp/ws" });
    const planSnapshots: unknown[] = [];
    await client.prompt(
      session.sessionId,
      [{ type: "text", text: "Explain the methodology" }],
      {
        onPlanUpdate: (entries) => planSnapshots.push(entries),
      },
    );

    assert.deepEqual(planSnapshots, [
      [
        {
          content: "Inspect paper metadata",
          status: "completed",
          priority: "high",
        },
        {
          content: "Read methods section",
          status: "in_progress",
          priority: "medium",
        },
        {
          content: "Summarize key findings",
          status: "pending",
        },
        {
          content: "Optional check",
          status: "skipped",
        },
      ],
    ]);
    await client.dispose();
  });
});
