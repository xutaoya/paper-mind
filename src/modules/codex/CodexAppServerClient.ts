import type {
  AntigravityModelInfo,
  AntigravityPermissionDecision,
  AntigravityPermissionRequest,
  AntigravityPlanEntry,
  AntigravityPromptBlock,
  AntigravityPromptResult,
  AntigravityToolCallInfo,
  AntigravityTurnCallbacks,
  AntigravityUsageInfo,
  ProcessSpawner,
  SpawnedProcess,
} from "../antigravity/AntigravityTypes";
import { defaultProcessSpawner } from "../antigravity/AntigravitySubprocess";

interface JsonRpcMessage {
  jsonrpc?: "2.0";
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string; data?: unknown };
}

export interface CodexMcpServerConfig {
  name: string;
  url: string;
  bearerToken: string;
}

export interface CodexAppServerClientOptions {
  binaryPath: string;
  mcpServer?: CodexMcpServerConfig;
  clientName?: string;
  clientVersion?: string;
  spawner?: ProcessSpawner;
  onLog?: (line: string) => void;
}

export interface CodexCatalogProbeResult {
  models: AntigravityModelInfo[];
  defaultModelId: string;
  tierName: string | null;
  requiresAuth: boolean;
}

export interface CodexThreadInfo {
  threadId: string;
  model: string;
}

const MCP_TOKEN_ENV_VAR = "PAPERMIND_ZOTERO_MCP_TOKEN";

function toFiniteNonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function escapeTomlString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function formatPlanTypeLabel(
  account: Record<string, unknown> | null,
): string | null {
  if (!account) return null;
  const type = String(account.type || "").toLowerCase();
  const planType = String(account.planType || "").trim();
  if (type === "chatgpt") {
    if (!planType) return "ChatGPT";
    const pretty = planType.charAt(0).toUpperCase() + planType.slice(1);
    return `ChatGPT ${pretty}`;
  }
  if (type === "apikey" || type === "api_key") {
    return "OpenAI API Key";
  }
  return planType || null;
}

export function normalizeCodexPlanSteps(raw: unknown): AntigravityPlanEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: AntigravityPlanEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const content = String(obj.step ?? obj.content ?? obj.title ?? "").trim();
    if (!content) continue;
    const statusRaw = String(obj.status || "")
      .trim()
      .toLowerCase();
    const status: AntigravityPlanEntry["status"] =
      statusRaw === "completed" || statusRaw === "done"
        ? "completed"
        : statusRaw === "inprogress" ||
            statusRaw === "in_progress" ||
            statusRaw === "in-progress" ||
            statusRaw === "running"
          ? "in_progress"
          : statusRaw === "failed" || statusRaw === "error"
            ? "failed"
            : "pending";
    entries.push({ content, status });
  }
  return entries;
}

export function normalizeCodexUsage(
  raw: Record<string, unknown> | undefined,
): AntigravityUsageInfo | undefined {
  if (!raw) return undefined;
  const last =
    raw.last && typeof raw.last === "object"
      ? (raw.last as Record<string, unknown>)
      : raw;
  const total =
    raw.total && typeof raw.total === "object"
      ? (raw.total as Record<string, unknown>)
      : undefined;

  const inputTokens = toFiniteNonNegativeNumber(last.inputTokens);
  const outputTokens = toFiniteNonNegativeNumber(last.outputTokens);
  const thoughtTokens = toFiniteNonNegativeNumber(last.reasoningOutputTokens);
  const cachedReadTokens = toFiniteNonNegativeNumber(last.cachedInputTokens);
  const totalTokens = toFiniteNonNegativeNumber(last.totalTokens);
  const used =
    toFiniteNonNegativeNumber(last.totalTokens) ??
    toFiniteNonNegativeNumber(total?.totalTokens);
  const size = toFiniteNonNegativeNumber(raw.modelContextWindow);

  const usage: AntigravityUsageInfo = {
    inputTokens,
    outputTokens,
    thoughtTokens,
    cachedReadTokens,
    totalTokens,
    used,
    size,
  };
  return Object.values(usage).some((v) => v !== undefined) ? usage : undefined;
}

function extractCodexMcpResultText(result: unknown): string | undefined {
  if (typeof result === "string") return result;
  if (!result || typeof result !== "object") return undefined;
  const obj = result as Record<string, unknown>;
  if (Array.isArray(obj.content)) {
    const texts: string[] = [];
    for (const part of obj.content) {
      if (typeof part === "string") {
        texts.push(part);
      } else if (
        part &&
        typeof part === "object" &&
        typeof (part as Record<string, unknown>).text === "string"
      ) {
        texts.push((part as Record<string, unknown>).text as string);
      }
    }
    if (texts.length > 0) return texts.join("\n");
  }
  if (typeof obj.text === "string") return obj.text;
  try {
    return JSON.stringify(result);
  } catch {
    return undefined;
  }
}

export function mapCodexThreadItemToToolCall(
  item: Record<string, unknown>,
  completed: boolean,
): AntigravityToolCallInfo | null {
  const type = String(item.type || "");
  const id = String(item.id || "");
  if (!id) return null;

  if (type === "mcpToolCall") {
    const server = String(item.server || "").trim();
    const tool = String(item.tool || "mcp_tool").trim();
    const statusRaw = String(item.status || "").toLowerCase();
    const status = completed
      ? statusRaw === "failed" || Boolean(item.error)
        ? "failed"
        : "completed"
      : "in_progress";
    const errorMsg =
      item.error && typeof item.error === "object"
        ? String((item.error as Record<string, unknown>).message || "")
        : typeof item.error === "string"
          ? item.error
          : "";
    return {
      toolCallId: id,
      title: server ? `${server}/${tool}` : tool,
      kind: "mcp",
      status,
      rawInput: item.arguments,
      rawOutput: item.result ?? item.error,
      content: errorMsg || extractCodexMcpResultText(item.result),
    };
  }

  if (type === "commandExecution") {
    const command = String(item.command || "Terminal command").trim();
    const statusRaw = String(item.status || "").toLowerCase();
    const exitCode = typeof item.exitCode === "number" ? item.exitCode : null;
    const status = completed
      ? statusRaw === "failed" ||
        statusRaw === "declined" ||
        (exitCode !== null && exitCode !== 0)
        ? "failed"
        : "completed"
      : "in_progress";
    return {
      toolCallId: id,
      title: command,
      kind: "execute",
      status,
      rawInput: { command, cwd: item.cwd },
      rawOutput: item.aggregatedOutput,
      content:
        typeof item.aggregatedOutput === "string"
          ? item.aggregatedOutput
          : undefined,
    };
  }

  if (type === "fileChange") {
    const changes = Array.isArray(item.changes) ? item.changes : [];
    const firstPath =
      changes[0] && typeof changes[0] === "object"
        ? String((changes[0] as Record<string, unknown>).path || "")
        : "";
    const statusRaw = String(item.status || "").toLowerCase();
    const status = completed
      ? statusRaw === "failed" || statusRaw === "declined"
        ? "failed"
        : "completed"
      : "in_progress";
    return {
      toolCallId: id,
      title: firstPath ? `Edit ${firstPath}` : "Edit files",
      kind: "edit",
      status,
      rawInput: { changes: changes.length, firstPath },
    };
  }

  if (type === "webSearch") {
    const query = String(item.query || "Web Search").trim();
    return {
      toolCallId: id,
      title: "web_search",
      kind: "search",
      status: completed ? "completed" : "in_progress",
      rawInput: { query },
    };
  }

  return null;
}

export function buildCodexAppServerArgs(mcpServer?: CodexMcpServerConfig): {
  arguments: string[];
  environment: Record<string, string>;
} {
  const args = ["app-server"];
  const env: Record<string, string> = {};
  if (mcpServer && mcpServer.url) {
    const safeName = mcpServer.name.replace(/[^a-zA-Z0-9_-]/g, "");
    args.push(
      "-c",
      `mcp_servers.${safeName}.url="${escapeTomlString(mcpServer.url)}"`,
    );
    if (mcpServer.bearerToken) {
      args.push(
        "-c",
        `mcp_servers.${safeName}.bearer_token_env_var="${MCP_TOKEN_ENV_VAR}"`,
      );
      env[MCP_TOKEN_ENV_VAR] = mcpServer.bearerToken;
    }
  }
  return { arguments: args, environment: env };
}

interface ActiveTurnState {
  threadId: string;
  turnId: string | null;
  callbacks: AntigravityTurnCallbacks;
  receivedTextDelta: boolean;
  hasEmittedThinking: boolean;
  needsThinkingSeparator: boolean;
  streamedReasoningItemIds: Set<string>;
  streamedAgentMessageItemIds: Set<string>;
  commentaryItemIds: Set<string>;
  streamedCommentaryItemIds: Set<string>;
  commentaryBuffers: Map<string, string>;
  commentarySegments: string[];
  consecutiveRetryErrors: number;
  lastErrorDetails?: string;
  latestUsage?: AntigravityUsageInfo;
  resolve: (result: AntigravityPromptResult) => void;
  reject: (error: Error) => void;
}

export class CodexAppServerClient {
  private proc: SpawnedProcess | null = null;
  private nextId = 1;
  private initialized = false;
  private disposed = false;
  private readonly pending = new Map<
    number,
    {
      resolve: (result: Record<string, unknown>) => void;
      reject: (error: Error) => void;
    }
  >();
  private readonly activeTurns = new Map<string, ActiveTurnState>();

  constructor(private readonly options: CodexAppServerClientOptions) {}

  isRunning(): boolean {
    return this.proc !== null && !this.disposed;
  }

  async start(): Promise<Record<string, unknown>> {
    if (this.proc && this.initialized) {
      return {};
    }
    this.disposed = false;
    const spawner = this.options.spawner ?? defaultProcessSpawner;
    const launch = buildCodexAppServerArgs(this.options.mcpServer);

    const proc = await spawner({
      command: this.options.binaryPath,
      arguments: launch.arguments,
      environment: launch.environment,
      stderr: "pipe",
    });
    this.proc = proc;

    proc.onStdoutLine((line) => this.handleStdoutLine(line));
    proc.onStderrLine((line) => {
      if (line.trim()) {
        this.options.onLog?.(`[codex stderr] ${line}`);
      }
    });

    void proc.wait().then(({ exitCode }) => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.initialized = false;
      const err = new Error(
        `Codex app-server exited unexpectedly (code ${exitCode}).`,
      );
      for (const [, waiter] of this.pending) {
        waiter.reject(err);
      }
      this.pending.clear();
      for (const [, turn] of this.activeTurns) {
        turn.reject(err);
      }
      this.activeTurns.clear();
    });

    const initResult = await this.request("initialize", {
      clientInfo: {
        name: this.options.clientName || "PaperMind",
        version: this.options.clientVersion || "3.3.22",
      },
      capabilities: {
        experimentalApi: true,
      },
    });
    await this.notify("initialized", {});
    this.initialized = true;
    return initResult;
  }

  async probeCatalog(): Promise<CodexCatalogProbeResult> {
    await this.start();
    const [modelsResult, configResult, accountResult] = await Promise.all([
      this.request("model/list", { includeHidden: false }).catch(
        () => ({}) as Record<string, unknown>,
      ),
      this.request("config/read", {}).catch(
        () => ({}) as Record<string, unknown>,
      ),
      this.request("account/read", { refreshToken: false }).catch(
        () => ({}) as Record<string, unknown>,
      ),
    ]);

    const rawList = Array.isArray(modelsResult.data)
      ? modelsResult.data
      : Array.isArray(modelsResult.models)
        ? modelsResult.models
        : [];
    const seen = new Set<string>();
    const models: AntigravityModelInfo[] = [];
    for (const item of rawList) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      if (obj.hidden === true) continue;
      const modelId = String(obj.model || obj.id || "").trim();
      if (!modelId || seen.has(modelId)) continue;
      seen.add(modelId);
      const name = String(obj.displayName || obj.name || modelId).trim();
      const supportedReasoningEfforts = Array.isArray(
        obj.supportedReasoningEfforts,
      )
        ? obj.supportedReasoningEfforts
            .map((entry) => {
              if (typeof entry === "string") return entry.trim();
              if (entry && typeof entry === "object") {
                return String(
                  (entry as Record<string, unknown>).reasoningEffort || "",
                ).trim();
              }
              return "";
            })
            .filter((effort): effort is string => Boolean(effort))
        : undefined;
      const defaultReasoningEffort =
        typeof obj.defaultReasoningEffort === "string" &&
        obj.defaultReasoningEffort.trim()
          ? obj.defaultReasoningEffort.trim()
          : undefined;
      models.push({
        modelId,
        name,
        ...(supportedReasoningEfforts && supportedReasoningEfforts.length > 0
          ? { supportedReasoningEfforts }
          : {}),
        ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
      });
    }

    const configObj =
      configResult.config && typeof configResult.config === "object"
        ? (configResult.config as Record<string, unknown>)
        : {};
    const defaultModelId = String(configObj.model || "").trim();

    const accountObj =
      accountResult.account && typeof accountResult.account === "object"
        ? (accountResult.account as Record<string, unknown>)
        : null;
    const requiresAuth =
      !accountObj && accountResult.requiresOpenaiAuth === true;

    return {
      models,
      defaultModelId: defaultModelId || models[0]?.modelId || "",
      tierName: formatPlanTypeLabel(accountObj),
      requiresAuth,
    };
  }

  async createThread(params: {
    cwd: string;
    model?: string;
    sandbox?: "read-only" | "workspace-write" | "danger-full-access";
    approvalPolicy?: "on-request" | "untrusted" | "never";
    developerInstructions?: string;
  }): Promise<CodexThreadInfo> {
    await this.start();
    const requestParams: Record<string, unknown> = {
      cwd: params.cwd,
      sandbox: params.sandbox || "workspace-write",
      approvalPolicy: params.approvalPolicy || "on-request",
    };
    if (params.model?.trim()) {
      requestParams.model = params.model.trim();
    }
    if (params.developerInstructions?.trim()) {
      requestParams.developerInstructions = params.developerInstructions.trim();
    }

    const result = await this.request("thread/start", requestParams);
    const threadObj =
      result.thread && typeof result.thread === "object"
        ? (result.thread as Record<string, unknown>)
        : {};
    const threadId = String(threadObj.id || result.threadId || "").trim();
    if (!threadId) {
      throw new Error("Codex app-server thread/start returned no thread id.");
    }
    return {
      threadId,
      model: String(result.model || params.model || "").trim(),
    };
  }

  async runTurn(
    threadId: string,
    blocks: AntigravityPromptBlock[],
    options: {
      model?: string;
      effort?: string;
      summary?: "auto" | "concise" | "detailed" | "none";
      callbacks?: AntigravityTurnCallbacks;
      abortSignal?: AbortSignal;
    } = {},
  ): Promise<AntigravityPromptResult> {
    await this.start();
    const input = blocks.map((block) =>
      block.type === "image"
        ? {
            type: "image",
            url: `data:${block.mimeType};base64,${block.data}`,
          }
        : {
            type: "text",
            text: block.text,
            text_elements: [],
          },
    );

    return new Promise<AntigravityPromptResult>((resolve, reject) => {
      const turnState: ActiveTurnState = {
        threadId,
        turnId: null,
        callbacks: options.callbacks || {},
        receivedTextDelta: false,
        hasEmittedThinking: false,
        needsThinkingSeparator: false,
        streamedReasoningItemIds: new Set(),
        streamedAgentMessageItemIds: new Set(),
        commentaryItemIds: new Set(),
        streamedCommentaryItemIds: new Set(),
        commentaryBuffers: new Map(),
        commentarySegments: [],
        consecutiveRetryErrors: 0,
        resolve,
        reject,
      };
      this.activeTurns.set(threadId, turnState);

      const onAbort = () => {
        if (turnState.turnId) {
          void this.request("turn/interrupt", {
            threadId,
            turnId: turnState.turnId,
          }).catch(() => undefined);
        }
        if (this.activeTurns.get(threadId) === turnState) {
          this.activeTurns.delete(threadId);
          const err = new Error("Request aborted");
          err.name = "AbortError";
          reject(err);
        }
      };

      const cleanup = () => {
        options.abortSignal?.removeEventListener("abort", onAbort);
      };

      const origResolve = turnState.resolve;
      const origReject = turnState.reject;
      turnState.resolve = (res) => {
        cleanup();
        origResolve(res);
      };
      turnState.reject = (err) => {
        cleanup();
        origReject(err);
      };

      if (options.abortSignal) {
        if (options.abortSignal.aborted) {
          onAbort();
          return;
        }
        options.abortSignal.addEventListener("abort", onAbort, { once: true });
      }

      const startParams: Record<string, unknown> = {
        threadId,
        input,
        summary: options.summary || "auto",
      };
      if (options.model?.trim()) {
        startParams.model = options.model.trim();
      }
      if (options.effort?.trim()) {
        startParams.effort = options.effort.trim();
      }

      void this.request("turn/start", startParams)
        .then((res) => {
          const turnObj =
            res.turn && typeof res.turn === "object"
              ? (res.turn as Record<string, unknown>)
              : {};
          if (typeof turnObj.id === "string" && turnObj.id) {
            turnState.turnId = turnObj.id;
          }
          if (options.abortSignal?.aborted && turnState.turnId) {
            void this.request("turn/interrupt", {
              threadId,
              turnId: turnState.turnId,
            }).catch(() => undefined);
          }
        })
        .catch((error) => {
          if (this.activeTurns.get(threadId) === turnState) {
            this.activeTurns.delete(threadId);
            turnState.reject(
              error instanceof Error ? error : new Error(String(error)),
            );
          }
        });
    });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    const proc = this.proc;
    this.proc = null;
    this.initialized = false;
    this.activeTurns.clear();
    for (const [, waiter] of this.pending) {
      waiter.reject(new Error("Codex app-server disposed."));
    }
    this.pending.clear();
    if (proc) {
      try {
        await proc.closeStdin();
      } catch {
        // Ignore close errors.
      }
      await proc.kill(300);
    }
  }

  private async request(
    method: string,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (!this.proc) {
      throw new Error("Codex app-server process is not running.");
    }
    const id = this.nextId++;
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params,
    });
    const promise = new Promise<Record<string, unknown>>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
    try {
      await this.proc.writeStdin(`${payload}\n`);
    } catch (error) {
      this.pending.delete(id);
      throw error instanceof Error ? error : new Error(String(error));
    }
    return promise;
  }

  private async notify(
    method: string,
    params: Record<string, unknown>,
  ): Promise<void> {
    if (!this.proc) return;
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      method,
      params,
    });
    try {
      await this.proc.writeStdin(`${payload}\n`);
    } catch {
      // Ignore shutdown notification errors.
    }
  }

  private async respond(
    id: number | string,
    result: Record<string, unknown>,
  ): Promise<void> {
    if (!this.proc) return;
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      id,
      result,
    });
    await this.proc.writeStdin(`${payload}\n`);
  }

  private findTurnState(threadId: string): ActiveTurnState | undefined {
    return (
      this.activeTurns.get(threadId) ||
      (this.activeTurns.size === 1
        ? Array.from(this.activeTurns.values())[0]
        : undefined)
    );
  }

  private handleStdoutLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;

    let message: JsonRpcMessage;
    try {
      message = JSON.parse(trimmed) as JsonRpcMessage;
    } catch {
      this.options.onLog?.(`[codex non-json] ${trimmed}`);
      return;
    }

    if (
      message.method === undefined &&
      message.id !== undefined &&
      message.id !== null
    ) {
      const waiter = this.pending.get(Number(message.id));
      if (!waiter) return;
      this.pending.delete(Number(message.id));
      if (message.error) {
        waiter.reject(
          new Error(
            message.error.message ||
              `Codex app-server error ${message.error.code ?? "unknown"}`,
          ),
        );
      } else {
        waiter.resolve(message.result || {});
      }
      return;
    }

    if (message.method && message.id !== undefined && message.id !== null) {
      void this.handleServerRequest(
        message.id,
        message.method,
        message.params || {},
      );
      return;
    }

    if (message.method) {
      this.handleNotification(message.method, message.params || {});
    }
  }

  private handleNotification(
    method: string,
    params: Record<string, unknown>,
  ): void {
    const threadId = String(params.threadId || "");
    const turn = this.findTurnState(threadId);
    if (!turn) return;
    if (
      !turn.turnId &&
      typeof params.turnId === "string" &&
      params.turnId.trim()
    ) {
      turn.turnId = params.turnId.trim();
    }

    switch (method) {
      case "turn/started": {
        const turnObj =
          params.turn && typeof params.turn === "object"
            ? (params.turn as Record<string, unknown>)
            : {};
        if (typeof turnObj.id === "string" && turnObj.id) {
          turn.turnId = turnObj.id;
        }
        break;
      }
      case "item/agentMessage/delta": {
        const delta = typeof params.delta === "string" ? params.delta : "";
        if (delta) {
          turn.consecutiveRetryErrors = 0;
          const itemId =
            typeof params.itemId === "string" ? params.itemId.trim() : "";
          if (itemId && turn.commentaryItemIds.has(itemId)) {
            if (turn.needsThinkingSeparator && turn.hasEmittedThinking) {
              turn.callbacks.onThinkingDelta?.("\n\n");
              turn.needsThinkingSeparator = false;
            }
            turn.hasEmittedThinking = true;
            turn.streamedCommentaryItemIds.add(itemId);
            turn.commentaryBuffers.set(
              itemId,
              (turn.commentaryBuffers.get(itemId) || "") + delta,
            );
            turn.callbacks.onThinkingDelta?.(delta);
            break;
          }
          turn.receivedTextDelta = true;
          if (itemId) {
            turn.streamedAgentMessageItemIds.add(itemId);
          }
          turn.callbacks.onTextDelta?.(delta);
        }
        break;
      }
      case "item/reasoning/summaryPartAdded": {
        const summaryIndex =
          typeof params.summaryIndex === "number" ? params.summaryIndex : 0;
        if (summaryIndex > 0 && turn.hasEmittedThinking) {
          turn.needsThinkingSeparator = true;
        }
        break;
      }
      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/textDelta": {
        const delta = typeof params.delta === "string" ? params.delta : "";
        if (delta) {
          turn.consecutiveRetryErrors = 0;
          if (turn.needsThinkingSeparator && turn.hasEmittedThinking) {
            turn.callbacks.onThinkingDelta?.("\n\n");
            turn.needsThinkingSeparator = false;
          }
          turn.hasEmittedThinking = true;
          const itemId =
            typeof params.itemId === "string" ? params.itemId.trim() : "";
          if (itemId) {
            turn.streamedReasoningItemIds.add(itemId);
          }
          turn.callbacks.onThinkingDelta?.(delta);
        }
        break;
      }
      case "error": {
        const errObj =
          params.error && typeof params.error === "object"
            ? (params.error as Record<string, unknown>)
            : {};
        const message = String(errObj.message || "Codex request error").trim();
        const details = String(errObj.additionalDetails || "").trim();
        const fullMessage = details
          ? `${message} (${details})`
          : turn.lastErrorDetails && !message.includes(turn.lastErrorDetails)
            ? `${message} (${turn.lastErrorDetails})`
            : message;
        if (details) {
          turn.lastErrorDetails = details;
        }
        const willRetry = params.willRetry === true;
        this.options.onLog?.(
          `[codex error] willRetry=${String(willRetry)} ${fullMessage}`,
        );

        if (!willRetry) {
          this.activeTurns.delete(turn.threadId);
          turn.reject(new Error(fullMessage));
          break;
        }

        turn.consecutiveRetryErrors += 1;
        const waitingForNetwork = /waiting for network/i.test(message);
        if (waitingForNetwork || turn.consecutiveRetryErrors >= 6) {
          if (turn.turnId) {
            void this.request("turn/interrupt", {
              threadId: turn.threadId,
              turnId: turn.turnId,
            }).catch(() => undefined);
          }
          this.activeTurns.delete(turn.threadId);
          turn.reject(new Error(fullMessage));
        }
        break;
      }
      case "warning": {
        const warningMsg = String(params.message || "").trim();
        if (warningMsg) {
          this.options.onLog?.(`[codex warning] ${warningMsg}`);
        }
        break;
      }
      case "item/started": {
        const item =
          params.item && typeof params.item === "object"
            ? (params.item as Record<string, unknown>)
            : null;
        if (!item) break;
        if (item.type === "agentMessage") {
          const phase =
            typeof item.phase === "string"
              ? item.phase.trim().toLowerCase()
              : "";
          const itemId = typeof item.id === "string" ? item.id.trim() : "";
          if (phase === "commentary" && itemId) {
            turn.commentaryItemIds.add(itemId);
            if (turn.hasEmittedThinking) {
              turn.needsThinkingSeparator = true;
            }
          }
          break;
        }
        const toolCall = mapCodexThreadItemToToolCall(item, false);
        if (toolCall) {
          turn.callbacks.onToolCall?.(toolCall);
        }
        break;
      }
      case "item/completed": {
        const item =
          params.item && typeof params.item === "object"
            ? (params.item as Record<string, unknown>)
            : null;
        if (!item) break;
        if (item.type === "agentMessage") {
          const itemId = typeof item.id === "string" ? item.id.trim() : "";
          const phase =
            typeof item.phase === "string"
              ? item.phase.trim().toLowerCase()
              : "";
          const isCommentary =
            phase === "commentary" ||
            (Boolean(itemId) && turn.commentaryItemIds.has(itemId));
          if (isCommentary) {
            const buffered = itemId
              ? turn.commentaryBuffers.get(itemId) || ""
              : "";
            if (itemId) {
              turn.commentaryBuffers.delete(itemId);
            }
            const alreadyStreamed = itemId
              ? turn.streamedCommentaryItemIds.has(itemId)
              : false;
            const completedText =
              typeof item.text === "string" ? item.text : "";
            const finalCommentary = (completedText || buffered).trim();
            if (finalCommentary) {
              turn.commentarySegments.push(finalCommentary);
            }
            if (!alreadyStreamed && finalCommentary) {
              if (turn.hasEmittedThinking) {
                turn.callbacks.onThinkingDelta?.("\n\n");
              }
              turn.hasEmittedThinking = true;
              if (itemId) {
                turn.streamedCommentaryItemIds.add(itemId);
              }
              turn.callbacks.onThinkingDelta?.(finalCommentary);
            }
            if (turn.hasEmittedThinking) {
              turn.needsThinkingSeparator = true;
            }
            break;
          }
          const alreadyStreamed = itemId
            ? turn.streamedAgentMessageItemIds.has(itemId)
            : turn.receivedTextDelta;
          if (!alreadyStreamed && typeof item.text === "string" && item.text) {
            turn.receivedTextDelta = true;
            if (itemId) {
              turn.streamedAgentMessageItemIds.add(itemId);
            }
            turn.callbacks.onTextDelta?.(item.text);
          }
          break;
        }
        if (item.type === "reasoning") {
          const itemId = typeof item.id === "string" ? item.id.trim() : "";
          const alreadyStreamed = itemId
            ? turn.streamedReasoningItemIds.has(itemId)
            : turn.hasEmittedThinking;
          if (!alreadyStreamed) {
            const summaryParts = Array.isArray(item.summary)
              ? item.summary
                  .filter((part): part is string => typeof part === "string")
                  .map((part) => part.trim())
                  .filter(Boolean)
              : [];
            const contentParts =
              summaryParts.length === 0 && Array.isArray(item.content)
                ? item.content
                    .filter((part): part is string => typeof part === "string")
                    .map((part) => part.trim())
                    .filter(Boolean)
                : [];
            const fallbackText = (
              summaryParts.length > 0 ? summaryParts : contentParts
            ).join("\n\n");
            if (fallbackText) {
              if (turn.hasEmittedThinking) {
                turn.callbacks.onThinkingDelta?.("\n\n");
              }
              turn.hasEmittedThinking = true;
              if (itemId) {
                turn.streamedReasoningItemIds.add(itemId);
              }
              turn.callbacks.onThinkingDelta?.(fallbackText);
            }
          }
          if (turn.hasEmittedThinking) {
            turn.needsThinkingSeparator = true;
          }
          break;
        }
        const toolCall = mapCodexThreadItemToToolCall(item, true);
        if (toolCall) {
          turn.callbacks.onToolCallUpdate?.(toolCall);
        }
        break;
      }
      case "turn/plan/updated": {
        const entries = normalizeCodexPlanSteps(params.plan);
        turn.callbacks.onPlanUpdate?.(entries);
        break;
      }
      case "thread/tokenUsage/updated": {
        const tokenUsage =
          params.tokenUsage && typeof params.tokenUsage === "object"
            ? (params.tokenUsage as Record<string, unknown>)
            : undefined;
        const normalized = normalizeCodexUsage(tokenUsage);
        if (normalized) {
          turn.latestUsage = normalized;
          turn.callbacks.onUsage?.(normalized);
        }
        break;
      }
      case "thread/name/updated": {
        const title = String(params.threadName || params.name || "").trim();
        if (title) {
          turn.callbacks.onTitleUpdate?.(title);
        }
        break;
      }
      case "turn/completed": {
        const turnObj =
          params.turn && typeof params.turn === "object"
            ? (params.turn as Record<string, unknown>)
            : {};
        const status = String(turnObj.status || "completed").toLowerCase();
        const errObj =
          turnObj.error && typeof turnObj.error === "object"
            ? (turnObj.error as Record<string, unknown>)
            : null;
        this.activeTurns.delete(turn.threadId);
        if (status === "failed") {
          const message = String(
            errObj?.message || "Codex turn failed.",
          ).trim();
          turn.reject(new Error(message));
          return;
        }
        if (status === "interrupted") {
          const abortErr = new Error("Request aborted");
          abortErr.name = "AbortError";
          turn.reject(abortErr);
          return;
        }
        if (!turn.receivedTextDelta) {
          const fallbackParts = [
            ...turn.commentarySegments,
            ...Array.from(turn.commentaryBuffers.values())
              .map((text) => text.trim())
              .filter(Boolean),
          ];
          const fallbackAnswer = fallbackParts.join("\n\n").trim();
          if (fallbackAnswer) {
            turn.receivedTextDelta = true;
            turn.callbacks.onTextDelta?.(fallbackAnswer);
          }
        }
        turn.resolve({
          stopReason: status || "completed",
          usage: turn.latestUsage,
        });
        break;
      }
      default:
        break;
    }
  }

  private async handleMcpElicitationRequest(
    requestId: number | string,
    params: Record<string, unknown>,
  ): Promise<void> {
    const threadId = String(params.threadId || "");
    const turn = this.findTurnState(threadId);
    const serverName = String(params.serverName || "mcp").trim() || "mcp";
    const mode = String(params.mode || "").trim();
    const meta =
      params._meta && typeof params._meta === "object"
        ? (params._meta as Record<string, unknown>)
        : null;
    const approvalKind = String(meta?.codex_approval_kind || "").trim();
    const toolName = String(meta?.tool_name || "").trim();
    const message = String(params.message || "").trim();
    const requestedSchema =
      params.requestedSchema && typeof params.requestedSchema === "object"
        ? (params.requestedSchema as Record<string, unknown>)
        : null;
    const schemaProps =
      requestedSchema?.properties &&
      typeof requestedSchema.properties === "object"
        ? Object.keys(requestedSchema.properties as Record<string, unknown>)
        : [];

    const isApprovalPrompt =
      approvalKind === "mcp_tool_call" ||
      (mode === "form" && schemaProps.length === 0);

    if (!isApprovalPrompt) {
      await this.respond(requestId, {
        action: "cancel",
        content: null,
        _meta: null,
      });
      return;
    }

    const title = toolName
      ? `${serverName}:${toolName}`
      : message || `Allow ${serverName} MCP tool`;
    const rawInput =
      meta?.tool_params && typeof meta.tool_params === "object"
        ? (meta.tool_params as Record<string, unknown>)
        : {
            serverName,
            ...(toolName ? { toolName } : {}),
            ...(message ? { message } : {}),
          };

    const request: AntigravityPermissionRequest = {
      sessionId: threadId,
      toolCall: {
        toolCallId: String(params.turnId || requestId),
        title,
        kind: "mcp",
        rawInput,
      },
      options: [
        { optionId: "accept", name: "Allow", kind: "allow_once" },
        {
          optionId: "acceptForSession",
          name: "Allow for session",
          kind: "allow_always",
        },
        { optionId: "decline", name: "Deny", kind: "reject_once" },
      ],
    };

    let decision: AntigravityPermissionDecision = { outcome: "cancelled" };
    if (turn?.callbacks.onPermissionRequest) {
      try {
        decision = await turn.callbacks.onPermissionRequest(request);
      } catch {
        decision = { outcome: "cancelled" };
      }
    }

    if (
      decision.outcome === "selected" &&
      (decision.optionId === "accept" ||
        decision.optionId === "acceptForSession")
    ) {
      const persistOptions = Array.isArray(meta?.persist)
        ? meta.persist.map((entry) => String(entry))
        : [];
      const responseMeta =
        decision.optionId === "acceptForSession" &&
        persistOptions.includes("session")
          ? { persist: "session" }
          : null;
      await this.respond(requestId, {
        action: "accept",
        content: {},
        _meta: responseMeta,
      });
      return;
    }

    if (decision.outcome === "selected" && decision.optionId === "decline") {
      await this.respond(requestId, {
        action: "decline",
        content: null,
        _meta: null,
      });
      return;
    }

    await this.respond(requestId, {
      action: "cancel",
      content: null,
      _meta: null,
    });
  }

  private async handleServerRequest(
    requestId: number | string,
    method: string,
    params: Record<string, unknown>,
  ): Promise<void> {
    if (method === "mcpServer/elicitation/request") {
      await this.handleMcpElicitationRequest(requestId, params);
      return;
    }

    if (
      method !== "item/commandExecution/requestApproval" &&
      method !== "item/fileChange/requestApproval"
    ) {
      await this.respond(requestId, {});
      return;
    }

    const threadId = String(params.threadId || "");
    const turn = this.findTurnState(threadId);
    const isCommand = method === "item/commandExecution/requestApproval";
    const title = isCommand
      ? String(params.command || params.reason || "Run terminal command")
      : String(params.reason || "Apply file changes");

    const request: AntigravityPermissionRequest = {
      sessionId: threadId,
      toolCall: {
        toolCallId: String(params.itemId || requestId),
        title,
        kind: isCommand ? "execute" : "edit",
        rawInput: isCommand
          ? { command: params.command, cwd: params.cwd, reason: params.reason }
          : { grantRoot: params.grantRoot, reason: params.reason },
      },
      options: [
        { optionId: "accept", name: "Allow", kind: "allow_once" },
        {
          optionId: "acceptForSession",
          name: "Allow for session",
          kind: "allow_always",
        },
        { optionId: "decline", name: "Deny", kind: "reject_once" },
      ],
    };

    let decision: AntigravityPermissionDecision = { outcome: "cancelled" };
    if (turn?.callbacks.onPermissionRequest) {
      try {
        decision = await turn.callbacks.onPermissionRequest(request);
      } catch {
        decision = { outcome: "cancelled" };
      }
    }

    const mappedDecision =
      decision.outcome === "selected" ? decision.optionId : "cancel";
    await this.respond(requestId, { decision: mappedDecision });
  }
}
