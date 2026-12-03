export type ChatEngineMode = "api" | "antigravity" | "codex";

export type AntigravityEnvStatus =
  | "checking"
  | "not_installed"
  | "need_login"
  | "ready"
  | "error";

export type AntigravityPlatform = "macos" | "linux" | "windows";

export interface AntigravityModelInfo {
  modelId: string;
  name: string;
  supportedReasoningEfforts?: string[];
  defaultReasoningEffort?: string;
}

export interface AntigravityEnvironmentSnapshot {
  status: AntigravityEnvStatus;
  binaryPath: string | null;
  version: string | null;
  models: AntigravityModelInfo[];
  activeModelId: string;
  tierName: string | null;
  errorMessage?: string;
  checkedAt: number;
}

export interface AntigravityHttpMcpServerConfig {
  type: "http";
  name: string;
  url: string;
  headers: Array<{ name: string; value: string }>;
}

export type AntigravityPromptBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export interface AntigravityToolCallInfo {
  toolCallId: string;
  title: string;
  kind?: string;
  status?: string;
  rawInput?: unknown;
  rawOutput?: unknown;
  content?: string;
}

export type AntigravityPlanEntryStatus =
  | "pending"
  | "in_progress"
  | "completed"
  | "failed"
  | "skipped";

export interface AntigravityPlanEntry {
  content: string;
  status: AntigravityPlanEntryStatus;
  priority?: "high" | "medium" | "low";
}

export interface AntigravityUsageInfo {
  used?: number;
  size?: number;
  inputTokens?: number;
  outputTokens?: number;
  thoughtTokens?: number;
  cachedReadTokens?: number;
  totalTokens?: number;
}

export interface AntigravityPermissionOption {
  optionId: string;
  name: string;
  kind?: string;
}

export interface AntigravityPermissionRequest {
  sessionId: string;
  toolCall?: {
    toolCallId?: string;
    title?: string;
    kind?: string;
    rawInput?: unknown;
  };
  options: AntigravityPermissionOption[];
}

export type AntigravityPermissionDecision =
  | { outcome: "selected"; optionId: string }
  | { outcome: "cancelled" };

export interface AntigravityTurnCallbacks {
  onThinkingDelta?: (delta: string) => void;
  onTextDelta?: (delta: string) => void;
  onToolCall?: (toolCall: AntigravityToolCallInfo) => void;
  onToolCallUpdate?: (toolCall: AntigravityToolCallInfo) => void;
  onPlanUpdate?: (entries: AntigravityPlanEntry[]) => void;
  onUsage?: (usage: AntigravityUsageInfo) => void;
  onTitleUpdate?: (title: string) => void;
  onPermissionRequest?: (
    request: AntigravityPermissionRequest,
  ) => Promise<AntigravityPermissionDecision>;
}

export interface AntigravityPromptResult {
  stopReason: string;
  usage?: AntigravityUsageInfo;
}

export interface SpawnProcessOptions {
  command: string;
  arguments: string[];
  workdir?: string;
  environment?: Record<string, string>;
  stderr?: "pipe" | "stdout";
}

export interface SpawnedProcess {
  writeStdin(text: string): Promise<void>;
  closeStdin(): Promise<void>;
  onStdoutLine(listener: (line: string) => void): void;
  onStderrLine(listener: (line: string) => void): void;
  kill(timeoutMs?: number): Promise<void>;
  wait(): Promise<{ exitCode: number }>;
}

export type ProcessSpawner = (
  options: SpawnProcessOptions,
) => Promise<SpawnedProcess>;
