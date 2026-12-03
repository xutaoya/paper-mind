import type {
  AntigravityHttpMcpServerConfig,
  AntigravityModelInfo,
  AntigravityPermissionDecision,
  AntigravityPermissionOption,
  AntigravityPermissionRequest,
  AntigravityPlanEntry,
  AntigravityPlanEntryStatus,
  AntigravityPromptBlock,
  AntigravityPromptResult,
  AntigravityToolCallInfo,
  AntigravityTurnCallbacks,
  AntigravityUsageInfo,
  ProcessSpawner,
  SpawnedProcess,
} from "./AntigravityTypes";
import { defaultProcessSpawner } from "./AntigravitySubprocess";

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id?: number | string | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { code?: number; message?: string; data?: unknown };
}

export interface AcpClientOptions {
  binaryPath: string;
  sandbox?: boolean;
  clientName?: string;
  clientVersion?: string;
  spawner?: ProcessSpawner;
  onLog?: (line: string) => void;
}

export interface AcpSessionInfo {
  sessionId: string;
  models: AntigravityModelInfo[];
  currentModelId?: string;
  tierName?: string | null;
}

function toFiniteNonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function normalizeAcpUsage(raw: unknown): AntigravityUsageInfo | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  const usage: AntigravityUsageInfo = {
    inputTokens:
      toFiniteNonNegativeNumber(obj.inputTokens) ??
      toFiniteNonNegativeNumber(obj.input_tokens) ??
      toFiniteNonNegativeNumber(obj.promptTokens) ??
      toFiniteNonNegativeNumber(obj.prompt_tokens),
    outputTokens:
      toFiniteNonNegativeNumber(obj.outputTokens) ??
      toFiniteNonNegativeNumber(obj.output_tokens) ??
      toFiniteNonNegativeNumber(obj.completionTokens) ??
      toFiniteNonNegativeNumber(obj.completion_tokens),
    thoughtTokens:
      toFiniteNonNegativeNumber(obj.thoughtTokens) ??
      toFiniteNonNegativeNumber(obj.thought_tokens) ??
      toFiniteNonNegativeNumber(obj.reasoningTokens) ??
      toFiniteNonNegativeNumber(obj.reasoning_tokens),
    cachedReadTokens:
      toFiniteNonNegativeNumber(obj.cachedReadTokens) ??
      toFiniteNonNegativeNumber(obj.cached_read_tokens),
    totalTokens:
      toFiniteNonNegativeNumber(obj.totalTokens) ??
      toFiniteNonNegativeNumber(obj.total_tokens),
    used: toFiniteNonNegativeNumber(obj.used),
    size: toFiniteNonNegativeNumber(obj.size),
  };
  const hasAny = Object.values(usage).some((v) => v !== undefined);
  return hasAny ? usage : undefined;
}

function normalizeAcpPlanStatus(raw: unknown): AntigravityPlanEntryStatus {
  const status = String(raw || "")
    .trim()
    .toLowerCase();
  if (
    status === "completed" ||
    status === "done" ||
    status === "finished" ||
    status === "success"
  ) {
    return "completed";
  }
  if (
    status === "in_progress" ||
    status === "in-progress" ||
    status === "running" ||
    status === "active"
  ) {
    return "in_progress";
  }
  if (status === "failed" || status === "error") {
    return "failed";
  }
  if (status === "skipped" || status === "cancelled" || status === "canceled") {
    return "skipped";
  }
  return "pending";
}

function normalizeAcpPlanEntries(raw: unknown): AntigravityPlanEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: AntigravityPlanEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const content = String(obj.content ?? obj.title ?? "").trim();
    if (!content) continue;
    const priorityRaw = String(obj.priority || "")
      .trim()
      .toLowerCase();
    const priority =
      priorityRaw === "high" ||
      priorityRaw === "medium" ||
      priorityRaw === "low"
        ? priorityRaw
        : undefined;
    entries.push({
      content,
      status: normalizeAcpPlanStatus(obj.status),
      ...(priority ? { priority } : {}),
    });
  }
  return entries;
}

function extractToolContentText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (const item of value) {
      if (typeof item === "string") {
        parts.push(item);
      } else if (item && typeof item === "object") {
        const obj = item as Record<string, unknown>;
        if (typeof obj.text === "string") {
          parts.push(obj.text);
        } else if (
          obj.content &&
          typeof obj.content === "object" &&
          typeof (obj.content as Record<string, unknown>).text === "string"
        ) {
          parts.push((obj.content as Record<string, unknown>).text as string);
        }
      }
    }
    return parts.length > 0 ? parts.join("\n") : undefined;
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (typeof obj.text === "string") return obj.text;
    try {
      return JSON.stringify(obj);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export class AntigravityAcpClient {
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
  private readonly sessionCallbacks = new Map<
    string,
    AntigravityTurnCallbacks
  >();

  constructor(private readonly options: AcpClientOptions) {}

  isRunning(): boolean {
    return this.proc !== null && !this.disposed;
  }

  async start(): Promise<Record<string, unknown>> {
    if (this.proc && this.initialized) {
      return {};
    }
    this.disposed = false;
    const spawner = this.options.spawner ?? defaultProcessSpawner;
    const args = ["acp"];
    if (this.options.sandbox !== false) {
      args.push("--sandbox");
    }

    const proc = await spawner({
      command: this.options.binaryPath,
      arguments: args,
      stderr: "pipe",
    });
    this.proc = proc;

    proc.onStdoutLine((line) => this.handleStdoutLine(line));
    proc.onStderrLine((line) => {
      if (line.trim()) {
        this.options.onLog?.(`[agy stderr] ${line}`);
      }
    });

    void proc.wait().then(({ exitCode }) => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.initialized = false;
      const err = new Error(
        `Antigravity ACP server exited unexpectedly (code ${exitCode}).`,
      );
      for (const [, waiter] of this.pending) {
        waiter.reject(err);
      }
      this.pending.clear();
    });

    const initResult = await this.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: {
        name: this.options.clientName || "PaperMind for Zotero",
        version: this.options.clientVersion || "3.3.22",
      },
    });
    this.initialized = true;
    return initResult;
  }

  async createSession(params: {
    cwd: string;
    mcpServers?: AntigravityHttpMcpServerConfig[];
    systemPromptAppend?: string;
  }): Promise<AcpSessionInfo> {
    await this.start();
    const requestParams: Record<string, unknown> = {
      cwd: params.cwd,
      mcpServers: params.mcpServers || [],
    };
    if (params.systemPromptAppend?.trim()) {
      requestParams._meta = {
        antigravity: {
          systemPrompt: {
            append: params.systemPromptAppend.trim(),
          },
        },
      };
    }

    const result = await this.request("session/new", requestParams);
    const sessionId = String(result.sessionId || "");
    if (!sessionId) {
      throw new Error("Antigravity ACP session/new returned no sessionId.");
    }

    const modelsContainer = result.models as
      | {
          availableModels?: Array<{ modelId?: string; name?: string }>;
          currentModelId?: string;
        }
      | undefined;
    const models: AntigravityModelInfo[] = (
      modelsContainer?.availableModels || []
    )
      .filter((m): m is { modelId: string; name?: string } =>
        Boolean(m?.modelId),
      )
      .map((m) => ({
        modelId: m.modelId,
        name: m.name || m.modelId,
      }));

    const tier = (
      result._meta as { antigravity?: { tier?: { name?: string } } } | undefined
    )?.antigravity?.tier?.name;

    return {
      sessionId,
      models,
      currentModelId: modelsContainer?.currentModelId,
      tierName: tier ?? null,
    };
  }

  async setModel(sessionId: string, modelId: string): Promise<void> {
    if (!modelId.trim()) return;
    await this.start();
    await this.request("session/set_model", {
      sessionId,
      modelId: modelId.trim(),
    });
  }

  async prompt(
    sessionId: string,
    promptBlocks: AntigravityPromptBlock[],
    callbacks: AntigravityTurnCallbacks = {},
    abortSignal?: AbortSignal,
  ): Promise<AntigravityPromptResult> {
    await this.start();
    this.sessionCallbacks.set(sessionId, callbacks);

    const onAbort = () => {
      void this.cancel(sessionId);
    };
    if (abortSignal) {
      if (abortSignal.aborted) {
        this.sessionCallbacks.delete(sessionId);
        const abortError = new Error("Request aborted");
        abortError.name = "AbortError";
        throw abortError;
      }
      abortSignal.addEventListener("abort", onAbort, { once: true });
    }

    try {
      const result = await this.request("session/prompt", {
        sessionId,
        prompt: promptBlocks,
      });
      const usage =
        normalizeAcpUsage(result.usage) ??
        normalizeAcpUsage(
          (result._meta as { usage?: unknown } | undefined)?.usage,
        );
      if (usage) {
        callbacks.onUsage?.(usage);
      }
      return {
        stopReason: String(result.stopReason || "end_turn"),
        usage,
      };
    } finally {
      abortSignal?.removeEventListener("abort", onAbort);
      this.sessionCallbacks.delete(sessionId);
    }
  }

  async cancel(sessionId: string): Promise<void> {
    if (!this.proc) return;
    await this.notify("session/cancel", { sessionId });
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.initialized = false;
    const proc = this.proc;
    this.proc = null;
    for (const [, waiter] of this.pending) {
      waiter.reject(new Error("Antigravity ACP client disposed."));
    }
    this.pending.clear();
    this.sessionCallbacks.clear();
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
      throw new Error("Antigravity ACP process is not running.");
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
      // Ignore notification write errors during shutdown.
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

  private handleStdoutLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;

    let message: JsonRpcResponse;
    try {
      message = JSON.parse(trimmed) as JsonRpcResponse;
    } catch {
      this.options.onLog?.(`[agy non-json] ${trimmed}`);
      return;
    }

    // Response to one of our outgoing requests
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
              `ACP error ${message.error.code ?? "unknown"}`,
          ),
        );
      } else {
        waiter.resolve(message.result || {});
      }
      return;
    }

    // Incoming notification: session/update
    if (message.method === "session/update") {
      this.handleSessionUpdate(message.params || {});
      return;
    }

    // Incoming server-to-client request: session/request_permission
    if (
      message.method === "session/request_permission" &&
      message.id !== undefined &&
      message.id !== null
    ) {
      void this.handlePermissionRequest(message.id, message.params || {});
    }
  }

  private handleSessionUpdate(params: Record<string, unknown>): void {
    const sessionId = String(params.sessionId || "");
    const callbacks =
      this.sessionCallbacks.get(sessionId) ||
      (this.sessionCallbacks.size === 1
        ? Array.from(this.sessionCallbacks.values())[0]
        : undefined);
    if (!callbacks) return;

    const update = (params.update || {}) as Record<string, unknown>;
    const kind = String(update.sessionUpdate || "");

    switch (kind) {
      case "agent_thought_chunk": {
        const text = extractToolContentText(update.content);
        if (text) callbacks.onThinkingDelta?.(text);
        break;
      }
      case "agent_message_chunk": {
        const text = extractToolContentText(update.content);
        if (text) callbacks.onTextDelta?.(text);
        break;
      }
      case "tool_call": {
        const info: AntigravityToolCallInfo = {
          toolCallId: String(update.toolCallId || ""),
          title: String(update.title || update.kind || "Tool"),
          kind: typeof update.kind === "string" ? update.kind : undefined,
          status:
            typeof update.status === "string" ? update.status : "in_progress",
          rawInput: update.rawInput,
          rawOutput: update.rawOutput,
          content: extractToolContentText(update.content),
        };
        if (info.toolCallId) callbacks.onToolCall?.(info);
        break;
      }
      case "tool_call_update": {
        const info: AntigravityToolCallInfo = {
          toolCallId: String(update.toolCallId || ""),
          title:
            typeof update.title === "string"
              ? update.title
              : String(update.kind || "Tool"),
          kind: typeof update.kind === "string" ? update.kind : undefined,
          status: typeof update.status === "string" ? update.status : undefined,
          rawInput: update.rawInput,
          rawOutput: update.rawOutput,
          content: extractToolContentText(update.content),
        };
        if (info.toolCallId) callbacks.onToolCallUpdate?.(info);
        break;
      }
      case "plan": {
        if (Array.isArray(update.entries)) {
          callbacks.onPlanUpdate?.(normalizeAcpPlanEntries(update.entries));
        }
        break;
      }
      case "usage_update": {
        const normalized = normalizeAcpUsage(update);
        if (normalized) {
          callbacks.onUsage?.(normalized);
        }
        break;
      }
      case "session_info_update": {
        if (typeof update.title === "string" && update.title.trim()) {
          callbacks.onTitleUpdate?.(update.title.trim());
        }
        break;
      }
      default:
        break;
    }
  }

  private async handlePermissionRequest(
    requestId: number | string,
    params: Record<string, unknown>,
  ): Promise<void> {
    const sessionId = String(params.sessionId || "");
    const callbacks =
      this.sessionCallbacks.get(sessionId) ||
      (this.sessionCallbacks.size === 1
        ? Array.from(this.sessionCallbacks.values())[0]
        : undefined);

    const rawOptions = Array.isArray(params.options) ? params.options : [];
    const options: AntigravityPermissionOption[] = rawOptions
      .filter(
        (opt): opt is Record<string, unknown> =>
          Boolean(opt) && typeof opt === "object",
      )
      .map((opt) => ({
        optionId: String(opt.optionId || opt.id || ""),
        name: String(opt.name || opt.label || opt.optionId || ""),
        kind: typeof opt.kind === "string" ? opt.kind : undefined,
      }))
      .filter((opt) => Boolean(opt.optionId));

    const request: AntigravityPermissionRequest = {
      sessionId,
      toolCall:
        params.toolCall && typeof params.toolCall === "object"
          ? (params.toolCall as AntigravityPermissionRequest["toolCall"])
          : undefined,
      options,
    };

    let decision: AntigravityPermissionDecision = { outcome: "cancelled" };
    if (callbacks?.onPermissionRequest) {
      try {
        decision = await callbacks.onPermissionRequest(request);
      } catch {
        decision = { outcome: "cancelled" };
      }
    }

    await this.respond(requestId, {
      outcome:
        decision.outcome === "selected"
          ? { outcome: "selected", optionId: decision.optionId }
          : { outcome: "cancelled" },
    });
  }
}
