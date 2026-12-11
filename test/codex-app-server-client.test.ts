import { assert } from "chai";
import {
  buildCodexAppServerArgs,
  CodexAppServerClient,
  normalizeCodexPlanSteps,
  normalizeCodexUsage,
} from "../src/modules/codex/CodexAppServerClient.ts";
import type {
  ProcessSpawner,
  SpawnProcessOptions,
  SpawnedProcess,
} from "../src/modules/antigravity/AntigravityTypes.ts";

class FakeCodexProcess implements SpawnedProcess {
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

describe("CodexAppServerClient", function () {
  it("builds MCP HTTP arguments using bearer_token_env_var without exposing secret in argv", function () {
    const launch = buildCodexAppServerArgs({
      name: "zotero-papermind",
      url: "http://127.0.0.1:43210/mcp",
      bearerToken: "top-secret-token",
    });
    assert.equal(launch.arguments[0], "app-server");
    assert.include(
      launch.arguments.join(" "),
      'mcp_servers.zotero-papermind.url="http://127.0.0.1:43210/mcp"',
    );
    assert.include(
      launch.arguments.join(" "),
      'mcp_servers.zotero-papermind.bearer_token_env_var="PAPERMIND_ZOTERO_MCP_TOKEN"',
    );
    assert.notInclude(launch.arguments.join(" "), "top-secret-token");
    assert.equal(
      launch.environment.PAPERMIND_ZOTERO_MCP_TOKEN,
      "top-secret-token",
    );
  });

  it("probes catalog, streams text/reasoning/tools/plan/usage, and handles approval round-trip", async function () {
    let approvalDecision: Record<string, unknown> | null = null;
    let fakeProc!: FakeCodexProcess;

    const spawner: ProcessSpawner = async (_opts: SpawnProcessOptions) => {
      fakeProc = new FakeCodexProcess((msg, emit) => {
        if (msg.method === "initialize") {
          emit({ jsonrpc: "2.0", id: msg.id, result: { userAgent: "Codex" } });
        } else if (msg.method === "model/list") {
          emit({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              data: [
                {
                  id: "gpt-6.2-sol",
                  model: "gpt-6.2-sol",
                  displayName: "GPT-6.2-Sol",
                  hidden: false,
                  defaultReasoningEffort: "low",
                  supportedReasoningEfforts: [
                    { reasoningEffort: "low" },
                    { reasoningEffort: "high" },
                    { reasoningEffort: "xhigh" },
                  ],
                },
                {
                  id: "hidden-model",
                  model: "hidden-model",
                  displayName: "Hidden",
                  hidden: true,
                },
              ],
            },
          });
        } else if (msg.method === "config/read") {
          emit({
            jsonrpc: "2.0",
            id: msg.id,
            result: { config: { model: "gpt-6.2-sol" } },
          });
        } else if (msg.method === "account/read") {
          emit({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              account: { type: "chatgpt", planType: "plus" },
              requiresOpenaiAuth: true,
            },
          });
        } else if (msg.method === "thread/start") {
          emit({
            jsonrpc: "2.0",
            id: msg.id,
            result: { thread: { id: "thr-1" }, model: "gpt-6.2-sol" },
          });
        } else if (msg.method === "turn/start") {
          emit({
            jsonrpc: "2.0",
            id: msg.id,
            result: { turn: { id: "turn-1", status: "inProgress" } },
          });
          queueMicrotask(() => {
            emit({
              jsonrpc: "2.0",
              method: "turn/plan/updated",
              params: {
                threadId: "thr-1",
                turnId: "turn-1",
                plan: [
                  { step: "Read abstract", status: "completed" },
                  { step: "Inspect methods", status: "inProgress" },
                ],
              },
            });
            emit({
              jsonrpc: "2.0",
              method: "item/reasoning/summaryTextDelta",
              params: {
                threadId: "thr-1",
                turnId: "turn-1",
                itemId: "r-1",
                delta: "Thinking...",
              },
            });
            emit({
              jsonrpc: "2.0",
              method: "item/started",
              params: {
                threadId: "thr-1",
                turnId: "turn-1",
                item: {
                  type: "mcpToolCall",
                  id: "mcp-1",
                  server: "zotero-papermind",
                  tool: "get_paper_metadata",
                  status: "inProgress",
                  arguments: { itemKey: "ITEM1" },
                },
              },
            });
            emit({
              jsonrpc: "2.0",
              id: 77,
              method: "item/commandExecution/requestApproval",
              params: {
                threadId: "thr-1",
                turnId: "turn-1",
                itemId: "cmd-1",
                command: "echo hi",
              },
            });
            setTimeout(() => {
              emit({
                jsonrpc: "2.0",
                method: "item/completed",
                params: {
                  threadId: "thr-1",
                  turnId: "turn-1",
                  item: {
                    type: "mcpToolCall",
                    id: "mcp-1",
                    server: "zotero-papermind",
                    tool: "get_paper_metadata",
                    status: "completed",
                    arguments: { itemKey: "ITEM1" },
                    result: { content: [{ type: "text", text: "Paper A" }] },
                  },
                },
              });
              emit({
                jsonrpc: "2.0",
                method: "item/agentMessage/delta",
                params: {
                  threadId: "thr-1",
                  turnId: "turn-1",
                  itemId: "msg-1",
                  delta: "Summary ready.",
                },
              });
              emit({
                jsonrpc: "2.0",
                method: "thread/tokenUsage/updated",
                params: {
                  threadId: "thr-1",
                  turnId: "turn-1",
                  tokenUsage: {
                    last: {
                      inputTokens: 800,
                      outputTokens: 120,
                      reasoningOutputTokens: 40,
                      cachedInputTokens: 200,
                      totalTokens: 920,
                    },
                    total: { totalTokens: 920 },
                    modelContextWindow: 200000,
                  },
                },
              });
              emit({
                jsonrpc: "2.0",
                method: "turn/completed",
                params: {
                  threadId: "thr-1",
                  turn: { id: "turn-1", status: "completed", error: null },
                },
              });
            }, 10);
          });
        } else if (msg.id === 77 && msg.result) {
          approvalDecision = msg.result as Record<string, unknown>;
        }
      });
      return fakeProc;
    };

    const client = new CodexAppServerClient({
      binaryPath: "/opt/homebrew/bin/codex",
      spawner,
    });
    const catalog = await client.probeCatalog();
    assert.deepEqual(catalog.models, [
      {
        modelId: "gpt-6.2-sol",
        name: "GPT-6.2-Sol",
        supportedReasoningEfforts: ["low", "high", "xhigh"],
        defaultReasoningEffort: "low",
      },
    ]);
    assert.equal(catalog.defaultModelId, "gpt-6.2-sol");
    assert.equal(catalog.tierName, "ChatGPT Plus");

    const thread = await client.createThread({ cwd: "/tmp/codex-ws" });
    assert.equal(thread.threadId, "thr-1");

    const thoughts: string[] = [];
    const texts: string[] = [];
    const tools: string[] = [];
    const plans: unknown[] = [];
    const usages: unknown[] = [];

    const result = await client.runTurn(
      thread.threadId,
      [{ type: "text", text: "Summarize" }],
      {
        model: "gpt-6.2-sol",
        effort: "xhigh",
        callbacks: {
          onThinkingDelta: (d) => thoughts.push(d),
          onTextDelta: (d) => texts.push(d),
          onToolCall: (tc) => tools.push(`start:${tc.title}`),
          onToolCallUpdate: (tc) =>
            tools.push(`done:${tc.status}:${tc.content}`),
          onPlanUpdate: (entries) => plans.push(entries),
          onUsage: (u) => usages.push(u),
          onPermissionRequest: async () => ({
            outcome: "selected",
            optionId: "acceptForSession",
          }),
        },
      },
    );

    assert.equal(result.stopReason, "completed");
    const turnStartReq = fakeProc.sent.find((m) => m.method === "turn/start");
    assert.equal(
      (turnStartReq?.params as Record<string, unknown> | undefined)?.effort,
      "xhigh",
    );
    assert.equal(
      (turnStartReq?.params as Record<string, unknown> | undefined)?.summary,
      "auto",
    );
    assert.equal(thoughts.join(""), "Thinking...");
    assert.equal(texts.join(""), "Summary ready.");
    assert.deepEqual(tools, [
      "start:zotero-papermind/get_paper_metadata",
      "done:completed:Paper A",
    ]);
    assert.deepEqual(plans, [
      [
        { content: "Read abstract", status: "completed" },
        { content: "Inspect methods", status: "in_progress" },
      ],
    ]);
    assert.equal(usages.length, 1);
    assert.equal(result.usage?.inputTokens, 800);
    assert.equal(result.usage?.size, 200000);
    assert.deepEqual(approvalDecision, { decision: "acceptForSession" });

    assert.deepEqual(
      normalizeCodexPlanSteps([{ step: "A", status: "inProgress" }]),
      [{ content: "A", status: "in_progress" }],
    );
    assert.equal(
      normalizeCodexUsage({
        last: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
        modelContextWindow: 100000,
      })?.size,
      100000,
    );

    await client.dispose();
    assert.isTrue(fakeProc.killed);
  });

  it("sends turn/interrupt when abortSignal fires", async function () {
    let fakeProc!: FakeCodexProcess;
    const spawner: ProcessSpawner = async () => {
      fakeProc = new FakeCodexProcess((msg, emit) => {
        if (msg.method === "initialize") {
          emit({ jsonrpc: "2.0", id: msg.id, result: {} });
        } else if (msg.method === "thread/start") {
          emit({
            jsonrpc: "2.0",
            id: msg.id,
            result: { thread: { id: "thr-abort" } },
          });
        } else if (msg.method === "turn/start") {
          emit({
            jsonrpc: "2.0",
            id: msg.id,
            result: { turn: { id: "turn-abort" } },
          });
        } else if (msg.method === "turn/interrupt") {
          emit({ jsonrpc: "2.0", id: msg.id, result: {} });
        }
      });
      return fakeProc;
    };

    const client = new CodexAppServerClient({
      binaryPath: "/opt/homebrew/bin/codex",
      spawner,
    });
    const thread = await client.createThread({ cwd: "/tmp/ws" });
    const controller = new AbortController();
    const turnPromise = client.runTurn(
      thread.threadId,
      [{ type: "text", text: "Long task" }],
      { abortSignal: controller.signal },
    );
    await new Promise((r) => setTimeout(r, 10));
    controller.abort();

    let caughtError: Error | null = null;
    try {
      await turnPromise;
    } catch (err) {
      caughtError = err as Error;
    }
    assert.isNotNull(caughtError);
    assert.equal(caughtError?.name, "AbortError");
    assert.isTrue(fakeProc.sent.some((m) => m.method === "turn/interrupt"));
    await client.dispose();
  });

  it("fails fast with readable details on fatal error or waiting-for-network loop", async function () {
    let fakeProc!: FakeCodexProcess;
    const spawner: ProcessSpawner = async () => {
      fakeProc = new FakeCodexProcess((msg, emit) => {
        if (msg.method === "initialize") {
          emit({ jsonrpc: "2.0", id: msg.id, result: {} });
        } else if (msg.method === "thread/start") {
          emit({
            jsonrpc: "2.0",
            id: msg.id,
            result: { thread: { id: "thr-err" } },
          });
        } else if (msg.method === "turn/start") {
          emit({
            jsonrpc: "2.0",
            id: msg.id,
            result: { turn: { id: "turn-err" } },
          });
          queueMicrotask(() => {
            emit({
              jsonrpc: "2.0",
              method: "error",
              params: {
                threadId: "thr-err",
                turnId: "turn-err",
                willRetry: true,
                error: {
                  message: "Reconnecting... 2/5",
                  additionalDetails: "Connection refused (os error 61)",
                },
              },
            });
            emit({
              jsonrpc: "2.0",
              method: "error",
              params: {
                threadId: "thr-err",
                turnId: "turn-err",
                willRetry: true,
                error: {
                  message: "Reconnecting... waiting for network",
                  additionalDetails: "Connection failed: error sending request",
                },
              },
            });
          });
        } else if (msg.method === "turn/interrupt") {
          emit({ jsonrpc: "2.0", id: msg.id, result: {} });
        }
      });
      return fakeProc;
    };

    const client = new CodexAppServerClient({
      binaryPath: "/opt/homebrew/bin/codex",
      spawner,
    });
    const thread = await client.createThread({ cwd: "/tmp/ws" });

    let caught: Error | null = null;
    try {
      await client.runTurn(thread.threadId, [{ type: "text", text: "你好" }]);
    } catch (err) {
      caught = err as Error;
    }

    assert.isNotNull(caught);
    assert.include(caught?.message || "", "waiting for network");
    assert.include(caught?.message || "", "Connection failed");
    assert.isTrue(fakeProc.sent.some((m) => m.method === "turn/interrupt"));
    await client.dispose();
  });

  it("handles mcpServer/elicitation/request approvals and non-approval forms with valid schema", async function () {
    const responses = new Map<number, Record<string, unknown>>();
    const seenPermissionTitles: string[] = [];
    let fakeProc!: FakeCodexProcess;

    const spawner: ProcessSpawner = async () => {
      fakeProc = new FakeCodexProcess((msg, emit) => {
        if (msg.method === "initialize") {
          emit({ jsonrpc: "2.0", id: msg.id, result: {} });
        } else if (msg.method === "thread/start") {
          emit({
            jsonrpc: "2.0",
            id: msg.id,
            result: { thread: { id: "thr-mcp" } },
          });
        } else if (msg.method === "turn/start") {
          emit({
            jsonrpc: "2.0",
            id: msg.id,
            result: { turn: { id: "turn-mcp" } },
          });
          queueMicrotask(() => {
            emit({
              jsonrpc: "2.0",
              id: 101,
              method: "mcpServer/elicitation/request",
              params: {
                threadId: "thr-mcp",
                turnId: "turn-mcp",
                serverName: "zotero-papermind",
                mode: "form",
                _meta: {
                  codex_approval_kind: "mcp_tool_call",
                  persist: ["session", "always"],
                  tool_name: "get_full_text",
                  tool_params: { itemKey: "ITEM1" },
                },
                message: 'Allow zotero-papermind to run "get_full_text"?',
                requestedSchema: { type: "object", properties: {} },
              },
            });
            emit({
              jsonrpc: "2.0",
              id: 102,
              method: "mcpServer/elicitation/request",
              params: {
                threadId: "thr-mcp",
                turnId: "turn-mcp",
                serverName: "zotero-papermind",
                mode: "form",
                _meta: {
                  codex_approval_kind: "mcp_tool_call",
                  persist: ["session"],
                  tool_name: "create_note",
                  tool_params: { content: "hi" },
                },
                message: 'Allow zotero-papermind to run "create_note"?',
                requestedSchema: { type: "object", properties: {} },
              },
            });
            emit({
              jsonrpc: "2.0",
              id: 103,
              method: "mcpServer/elicitation/request",
              params: {
                threadId: "thr-mcp",
                turnId: "turn-mcp",
                serverName: "other-server",
                mode: "form",
                _meta: null,
                message: "Enter API key",
                requestedSchema: {
                  type: "object",
                  properties: { apiKey: { type: "string" } },
                },
              },
            });
          });
        } else if (
          msg.method === undefined &&
          typeof msg.id === "number" &&
          msg.result
        ) {
          responses.set(msg.id, msg.result as Record<string, unknown>);
          if (responses.size === 3) {
            emit({
              jsonrpc: "2.0",
              method: "turn/completed",
              params: {
                threadId: "thr-mcp",
                turn: { id: "turn-mcp", status: "completed" },
              },
            });
          }
        }
      });
      return fakeProc;
    };

    const client = new CodexAppServerClient({
      binaryPath: "/opt/homebrew/bin/codex",
      spawner,
    });
    const thread = await client.createThread({ cwd: "/tmp/ws" });

    await client.runTurn(
      thread.threadId,
      [{ type: "text", text: "Read PDF" }],
      {
        callbacks: {
          onPermissionRequest: async (req) => {
            seenPermissionTitles.push(req.toolCall.title);
            if (req.toolCall.title === "zotero-papermind:get_full_text") {
              return { outcome: "selected", optionId: "acceptForSession" };
            }
            return { outcome: "selected", optionId: "decline" };
          },
        },
      },
    );

    assert.deepEqual(seenPermissionTitles, [
      "zotero-papermind:get_full_text",
      "zotero-papermind:create_note",
    ]);
    assert.deepEqual(responses.get(101), {
      action: "accept",
      content: {},
      _meta: { persist: "session" },
    });
    assert.deepEqual(responses.get(102), {
      action: "decline",
      content: null,
      _meta: null,
    });
    assert.deepEqual(responses.get(103), {
      action: "cancel",
      content: null,
      _meta: null,
    });
    await client.dispose();
  });

  it("separates reasoning summary parts and falls back to completed reasoning item when deltas were not streamed", async function () {
    let fakeProc!: FakeCodexProcess;
    const spawner: ProcessSpawner = async () => {
      fakeProc = new FakeCodexProcess((msg, emit) => {
        if (msg.method === "initialize") {
          emit({ jsonrpc: "2.0", id: msg.id, result: {} });
        } else if (msg.method === "thread/start") {
          emit({
            jsonrpc: "2.0",
            id: msg.id,
            result: { thread: { id: "thr-reason" } },
          });
        } else if (msg.method === "turn/start") {
          emit({
            jsonrpc: "2.0",
            id: msg.id,
            result: { turn: { id: "turn-reason" } },
          });
          queueMicrotask(() => {
            emit({
              jsonrpc: "2.0",
              method: "item/reasoning/summaryPartAdded",
              params: {
                threadId: "thr-reason",
                turnId: "turn-reason",
                itemId: "r-streamed",
                summaryIndex: 0,
              },
            });
            emit({
              jsonrpc: "2.0",
              method: "item/reasoning/summaryTextDelta",
              params: {
                threadId: "thr-reason",
                turnId: "turn-reason",
                itemId: "r-streamed",
                summaryIndex: 0,
                delta: "First summary part",
              },
            });
            emit({
              jsonrpc: "2.0",
              method: "item/reasoning/summaryPartAdded",
              params: {
                threadId: "thr-reason",
                turnId: "turn-reason",
                itemId: "r-streamed",
                summaryIndex: 1,
              },
            });
            emit({
              jsonrpc: "2.0",
              method: "item/reasoning/summaryTextDelta",
              params: {
                threadId: "thr-reason",
                turnId: "turn-reason",
                itemId: "r-streamed",
                summaryIndex: 1,
                delta: "Second summary part",
              },
            });
            // Duplicate completed event for already-streamed item should not repeat
            emit({
              jsonrpc: "2.0",
              method: "item/completed",
              params: {
                threadId: "thr-reason",
                turnId: "turn-reason",
                item: {
                  type: "reasoning",
                  id: "r-streamed",
                  summary: ["First summary part", "Second summary part"],
                  content: [],
                },
              },
            });
            // Completed-only reasoning item should emit fallback summary text
            emit({
              jsonrpc: "2.0",
              method: "item/completed",
              params: {
                threadId: "thr-reason",
                turnId: "turn-reason",
                item: {
                  type: "reasoning",
                  id: "r-fallback",
                  summary: [],
                  content: ["Fallback reasoning content"],
                },
              },
            });
            emit({
              jsonrpc: "2.0",
              method: "turn/completed",
              params: {
                threadId: "thr-reason",
                turn: { id: "turn-reason", status: "completed" },
              },
            });
          });
        }
      });
      return fakeProc;
    };

    const client = new CodexAppServerClient({
      binaryPath: "/opt/homebrew/bin/codex",
      spawner,
    });
    const thread = await client.createThread({ cwd: "/tmp/ws" });
    const thoughts: string[] = [];

    await client.runTurn(thread.threadId, [{ type: "text", text: "Think" }], {
      summary: "detailed",
      callbacks: {
        onThinkingDelta: (delta) => thoughts.push(delta),
      },
    });

    const turnStartReq = fakeProc.sent.find((m) => m.method === "turn/start");
    assert.equal(
      (turnStartReq?.params as Record<string, unknown> | undefined)?.summary,
      "detailed",
    );
    assert.equal(
      thoughts.join(""),
      "First summary part\n\nSecond summary part\n\nFallback reasoning content",
    );
    await client.dispose();
  });

  it("routes commentary phase agent messages into thinking stream while keeping final_answer in main text", async function () {
    const spawner: ProcessSpawner = async () => {
      return new FakeCodexProcess((msg, emit) => {
        if (msg.method === "initialize") {
          emit({ jsonrpc: "2.0", id: msg.id, result: {} });
        } else if (msg.method === "thread/start") {
          emit({
            jsonrpc: "2.0",
            id: msg.id,
            result: { thread: { id: "thr-commentary" } },
          });
        } else if (msg.method === "turn/start") {
          emit({
            jsonrpc: "2.0",
            id: msg.id,
            result: { turn: { id: "turn-commentary" } },
          });
          queueMicrotask(() => {
            emit({
              jsonrpc: "2.0",
              method: "item/started",
              params: {
                threadId: "thr-commentary",
                turnId: "turn-commentary",
                item: {
                  type: "agentMessage",
                  id: "msg-c1",
                  phase: "commentary",
                  text: "",
                },
              },
            });
            emit({
              jsonrpc: "2.0",
              method: "item/agentMessage/delta",
              params: {
                threadId: "thr-commentary",
                turnId: "turn-commentary",
                itemId: "msg-c1",
                delta: "我先核对原文里的公式和图。",
              },
            });
            emit({
              jsonrpc: "2.0",
              method: "item/completed",
              params: {
                threadId: "thr-commentary",
                turnId: "turn-commentary",
                item: {
                  type: "agentMessage",
                  id: "msg-c1",
                  phase: "commentary",
                  text: "我先核对原文里的公式和图。",
                },
              },
            });
            emit({
              jsonrpc: "2.0",
              method: "item/started",
              params: {
                threadId: "thr-commentary",
                turnId: "turn-commentary",
                item: {
                  type: "agentMessage",
                  id: "msg-f1",
                  phase: "final_answer",
                  text: "",
                },
              },
            });
            emit({
              jsonrpc: "2.0",
              method: "item/agentMessage/delta",
              params: {
                threadId: "thr-commentary",
                turnId: "turn-commentary",
                itemId: "msg-f1",
                delta: "这是最终解释。",
              },
            });
            emit({
              jsonrpc: "2.0",
              method: "item/completed",
              params: {
                threadId: "thr-commentary",
                turnId: "turn-commentary",
                item: {
                  type: "agentMessage",
                  id: "msg-f1",
                  phase: "final_answer",
                  text: "这是最终解释。",
                },
              },
            });
            emit({
              jsonrpc: "2.0",
              method: "turn/completed",
              params: {
                threadId: "thr-commentary",
                turn: { id: "turn-commentary", status: "completed" },
              },
            });
          });
        }
      });
    };

    const client = new CodexAppServerClient({
      binaryPath: "/opt/homebrew/bin/codex",
      spawner,
    });
    const thread = await client.createThread({ cwd: "/tmp/ws" });
    const thoughts: string[] = [];
    const texts: string[] = [];

    await client.runTurn(thread.threadId, [{ type: "text", text: "Explain" }], {
      callbacks: {
        onThinkingDelta: (delta) => thoughts.push(delta),
        onTextDelta: (delta) => texts.push(delta),
      },
    });

    assert.equal(thoughts.join(""), "我先核对原文里的公式和图。");
    assert.equal(texts.join(""), "这是最终解释。");
    await client.dispose();
  });

  it("promotes commentary to answer text if a turn completes with only commentary", async function () {
    const spawner: ProcessSpawner = async () => {
      return new FakeCodexProcess((msg, emit) => {
        if (msg.method === "initialize") {
          emit({ jsonrpc: "2.0", id: msg.id, result: {} });
        } else if (msg.method === "thread/start") {
          emit({
            jsonrpc: "2.0",
            id: msg.id,
            result: { thread: { id: "thr-only-c" } },
          });
        } else if (msg.method === "turn/start") {
          emit({
            jsonrpc: "2.0",
            id: msg.id,
            result: { turn: { id: "turn-only-c" } },
          });
          queueMicrotask(() => {
            emit({
              jsonrpc: "2.0",
              method: "item/started",
              params: {
                threadId: "thr-only-c",
                turnId: "turn-only-c",
                item: {
                  type: "agentMessage",
                  id: "msg-c-only",
                  phase: "commentary",
                  text: "",
                },
              },
            });
            emit({
              jsonrpc: "2.0",
              method: "item/agentMessage/delta",
              params: {
                threadId: "thr-only-c",
                turnId: "turn-only-c",
                itemId: "msg-c-only",
                delta: "仅有的说明内容。",
              },
            });
            emit({
              jsonrpc: "2.0",
              method: "item/completed",
              params: {
                threadId: "thr-only-c",
                turnId: "turn-only-c",
                item: {
                  type: "agentMessage",
                  id: "msg-c-only",
                  phase: "commentary",
                  text: "仅有的说明内容。",
                },
              },
            });
            emit({
              jsonrpc: "2.0",
              method: "turn/completed",
              params: {
                threadId: "thr-only-c",
                turn: { id: "turn-only-c", status: "completed" },
              },
            });
          });
        }
      });
    };

    const client = new CodexAppServerClient({
      binaryPath: "/opt/homebrew/bin/codex",
      spawner,
    });
    const thread = await client.createThread({ cwd: "/tmp/ws" });
    const texts: string[] = [];

    await client.runTurn(thread.threadId, [{ type: "text", text: "Explain" }], {
      callbacks: {
        onTextDelta: (delta) => texts.push(delta),
      },
    });

    assert.equal(texts.join(""), "仅有的说明内容。");
    await client.dispose();
  });
});
