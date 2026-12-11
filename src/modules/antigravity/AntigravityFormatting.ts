import type {
  ChatMessageTurnUsage,
  ExecutionPlan,
  ExecutionPlanStatus,
  ExecutionPlanStep,
  ExecutionPlanStepStatus,
} from "../../types/chat";
import type {
  AntigravityPermissionDecision,
  AntigravityPermissionRequest,
  AntigravityPlanEntry,
  AntigravityToolCallInfo,
  AntigravityUsageInfo,
} from "./AntigravityTypes";

export const READ_ONLY_ZOTERO_MCP_TOOLS = new Set<string>([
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
]);

export interface AntigravityToolStatusLabels {
  calling: string;
  completed: string;
  error: string;
}

const DEFAULT_STATUS_LABELS: AntigravityToolStatusLabels = {
  calling: "Running...",
  completed: "Completed",
  error: "Failed",
};

export type AntigravityContentSegment =
  | { kind: "text"; text: string }
  | { kind: "tool"; id: string; info: AntigravityToolCallInfo };

function escapeToolTagValue(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(0, maxLength - 1))}…`;
}

/**
 * Strip noisy MCP server prefixes (e.g. `zotero-papermind/get_pages`,
 * `mcp__zotero-papermind__search_items`, `Run mcp_zotero-papermind_get_pages`,
 * `Run mcp Zotero-papermind Get Paper Metadata`) so tool cards match
 * PaperMind's native tool names and search-card detection.
 */
export function stripAntigravityToolPrefix(rawName: string): string {
  const trimmed = rawName.trim();
  if (!trimmed) return "Antigravity Tool";
  const zoteroMatch = trimmed.match(
    /^(?:run\s+)?(?:mcp[\s_:/-]+)?zotero[\s_-]*papermind[\s_:/-]+(.+)$/i,
  );
  if (zoteroMatch) {
    const candidate = zoteroMatch[1]
      .trim()
      .replace(/[\s-]+/g, "_")
      .replace(/[^a-zA-Z0-9_]/g, "")
      .toLowerCase();
    if (candidate) return candidate;
  }
  const withoutMcpPrefix = trimmed
    .replace(/^(?:run\s+)?mcp__[^_]+(?:-[^_]+)*__/i, "")
    .replace(/^(?:run\s+)?(?:mcp[:/])?zotero-papermind[:/]/i, "");
  return withoutMcpPrefix.trim() || trimmed;
}

/**
 * Merge a `tool_call_update` payload into an existing tool call record without
 * wiping previously received title, args, content, or rawOutput when an update
 * only carries a status transition.
 */
export function mergeAntigravityToolCallUpdate(
  existing: AntigravityToolCallInfo,
  update: AntigravityToolCallInfo,
): AntigravityToolCallInfo {
  const nextTitle =
    update.title && update.title.trim() && update.title !== "Tool"
      ? update.title
      : existing.title;
  const nextContent =
    typeof update.content === "string" && update.content.trim().length > 0
      ? update.content
      : existing.content;
  return {
    ...existing,
    ...update,
    title: nextTitle,
    kind: update.kind ?? existing.kind,
    status: update.status ?? existing.status,
    rawInput:
      update.rawInput !== undefined ? update.rawInput : existing.rawInput,
    rawOutput:
      update.rawOutput !== undefined ? update.rawOutput : existing.rawOutput,
    content: nextContent,
  };
}

/**
 * Unwrap common MCP / ACP tool output envelopes (`{ content: [{ type: "text", text }] }`,
 * JSON-encoded strings, nested text blocks) into clean readable text.
 */
export function extractReadableToolOutput(
  content?: string,
  rawOutput?: unknown,
  maxLength = 1200,
): string {
  const unwrapValue = (value: unknown, depth = 0): string => {
    if (value === undefined || value === null || depth > 4) return "";
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (!trimmed) return "";
      if (
        (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
        (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
        (trimmed.startsWith('"') && trimmed.endsWith('"'))
      ) {
        try {
          const parsed = JSON.parse(trimmed) as unknown;
          if (typeof parsed === "string") {
            return parsed.trim();
          }
          const nested = unwrapValue(parsed, depth + 1);
          if (nested) return nested;
        } catch {
          // Keep original string if not valid JSON.
        }
      }
      return trimmed;
    }

    if (Array.isArray(value)) {
      const parts = value
        .map((entry) => unwrapValue(entry, depth + 1))
        .filter(Boolean);
      return parts.join("\n").trim();
    }

    if (typeof value === "object") {
      const obj = value as Record<string, unknown>;
      if (typeof obj.text === "string" && obj.text.trim()) {
        return unwrapValue(obj.text, depth + 1);
      }
      if (obj.content !== undefined) {
        const inner = unwrapValue(obj.content, depth + 1);
        if (inner) return inner;
      }
      if (typeof obj.result === "string" && obj.result.trim()) {
        return unwrapValue(obj.result, depth + 1);
      }
      if (typeof obj.output === "string" && obj.output.trim()) {
        return unwrapValue(obj.output, depth + 1);
      }
      if (typeof obj.message === "string" && obj.message.trim()) {
        return obj.message.trim();
      }
      if (depth === 0) {
        try {
          return JSON.stringify(obj, null, 2);
        } catch {
          return String(obj);
        }
      }
    }

    return depth === 0 ? String(value) : "";
  };

  const primary = unwrapValue(content) || unwrapValue(rawOutput);
  if (!primary) return "";
  return truncateText(primary.replace(/\r\n/g, "\n").trim(), maxLength);
}

/**
 * Format tool arguments into concise key=value pairs matching native PaperMind
 * tool cards, avoiding raw JSON blobs in card headers.
 */
export function formatAntigravityToolArgs(
  rawInput: unknown,
  toolName = "",
): string {
  if (rawInput === undefined || rawInput === null) return "";
  const normalized = stripAntigravityToolPrefix(toolName);
  const isSearchTool =
    normalized === "web_search" || normalized === "search_scholarly_sources";
  const maxLen = isSearchTool ? 240 : 100;

  let parsed = rawInput;
  if (typeof rawInput === "string") {
    const trimmed = rawInput.trim();
    if (!trimmed) return "";
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        return truncateText(trimmed, maxLen);
      }
    } else {
      return truncateText(trimmed, maxLen);
    }
  }

  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    const entries = Object.entries(parsed as Record<string, unknown>).filter(
      ([, value]) => value !== undefined && value !== null && value !== "",
    );
    if (entries.length === 0) return "";
    if (isSearchTool) {
      try {
        return truncateText(JSON.stringify(parsed), maxLen);
      } catch {
        // Fall through to key=value display.
      }
    }
    const formatted = entries
      .map(([key, value]) => {
        if (typeof value === "string") {
          return `${key}=${JSON.stringify(truncateText(value, 48))}`;
        }
        try {
          return `${key}=${JSON.stringify(value)}`;
        } catch {
          return `${key}=${String(value)}`;
        }
      })
      .join(", ");
    return truncateText(formatted, maxLen);
  }

  try {
    return truncateText(JSON.stringify(parsed), maxLen);
  } catch {
    return truncateText(String(parsed), maxLen);
  }
}

export function buildAntigravityToolCallTag(
  info: AntigravityToolCallInfo,
  labels: AntigravityToolStatusLabels = DEFAULT_STATUS_LABELS,
): string {
  const rawStatus = (info.status || "in_progress").toLowerCase();
  const status: "calling" | "completed" | "error" =
    rawStatus === "completed" || rawStatus === "done"
      ? "completed"
      : rawStatus === "failed" || rawStatus === "error"
        ? "error"
        : "calling";
  const statusIcon =
    status === "calling" ? "⏳" : status === "completed" ? "✓" : "✗";
  const statusText = escapeToolTagValue(
    status === "calling"
      ? labels.calling
      : status === "completed"
        ? labels.completed
        : labels.error,
  );
  const displayName = stripAntigravityToolPrefix(
    info.title || info.kind || "Antigravity Tool",
  );
  const escapedName = escapeToolTagValue(`${statusIcon} ${displayName}`);
  const argsText = formatAntigravityToolArgs(info.rawInput, displayName);
  const escapedArgs = argsText ? escapeToolTagValue(argsText) : "";
  const resultText =
    status === "calling"
      ? ""
      : extractReadableToolOutput(info.content, info.rawOutput, 1200);
  const escapedResult = resultText ? escapeToolTagValue(resultText) : "";
  const expandKey = escapeToolTagValue(info.toolCallId || displayName).replace(
    /"/g,
    "&quot;",
  );

  let card = `<tool-call status="${status}" expand-key="${expandKey}">\n`;
  card += `<tool-name>${escapedName}</tool-name>\n`;
  if (escapedArgs) {
    card += `<tool-args>${escapedArgs}</tool-args>\n`;
  }
  card += `<tool-status>${statusText}</tool-status>\n`;
  if (escapedResult) {
    card += `<tool-result>${escapedResult}</tool-result>\n`;
  }
  card += `</tool-call>`;
  return card;
}

function separatorAfterTool(text: string): string {
  return text && !text.startsWith("\n\n") ? "\n\n" : "";
}

function separatorBeforeTool(previous: string): string {
  if (!previous || previous.endsWith("\n\n")) return "";
  return previous.endsWith("\n") ? "\n" : "\n\n";
}

/**
 * Render interleaved text and tool-call segments with clean paragraph padding
 * around tool cards so adjacent Markdown headings, lists, and tables always
 * parse cleanly.
 */
export function renderAntigravityContentSegments(
  segments: readonly AntigravityContentSegment[],
  labels: AntigravityToolStatusLabels = DEFAULT_STATUS_LABELS,
): string {
  const parts: string[] = [];
  for (const segment of segments) {
    if (segment.kind === "text") {
      if (!segment.text) continue;
      const prev = parts[parts.length - 1];
      if (prev?.endsWith("</tool-call>"))
        parts.push(separatorAfterTool(segment.text));
      parts.push(segment.text);
    } else {
      const card = buildAntigravityToolCallTag(segment.info, labels);
      const prev = parts[parts.length - 1];
      parts.push(separatorBeforeTool(prev || ""), card);
    }
  }
  return parts.join("");
}

/** Live Codex and ACP turns can append thousands of deltas after a single tool. */
export class ExternalAgentTurnContent {
  private readonly parts: string[] = [];
  private readonly tools = new Map<
    string,
    { index: number; info: AntigravityToolCallInfo }
  >();
  private readonly completedText: string[] = [];
  private throughLastTool = "";
  private tail = "";

  constructor(private readonly labels: AntigravityToolStatusLabels) {}

  appendText(delta: string): void {
    this.tail += delta;
  }

  get content(): string {
    return this.throughLastTool
      ? this.throughLastTool + separatorAfterTool(this.tail) + this.tail
      : this.tail;
  }

  get answerText(): string {
    return this.completedText.join("") + this.tail;
  }

  updateTool(update: AntigravityToolCallInfo): AntigravityToolCallInfo {
    const slot = this.tools.get(update.toolCallId);
    if (slot) {
      slot.info = mergeAntigravityToolCallUpdate(slot.info, update);
      const card = buildAntigravityToolCallTag(slot.info, this.labels);
      if (this.parts[slot.index] !== card) {
        this.parts[slot.index] = card;
        this.throughLastTool = this.parts.join("");
      }
      return slot.info;
    }

    const text =
      (this.throughLastTool ? separatorAfterTool(this.tail) : "") + this.tail;
    const gap = separatorBeforeTool(this.tail || this.throughLastTool);
    const card = buildAntigravityToolCallTag(update, this.labels);
    if (this.tail) this.completedText.push(this.tail);
    this.parts.push(text + gap, card);
    this.tools.set(update.toolCallId, {
      index: this.parts.length - 1,
      info: update,
    });
    this.throughLastTool += text + gap + card;
    this.tail = "";
    return update;
  }
}

export interface AntigravityApprovalTarget {
  policyToolName: string;
  riskLevel: "read" | "write" | "high_cost";
  description: string;
}

function isWorkspaceContextRead(
  request: AntigravityPermissionRequest,
): boolean {
  const kind = (request.toolCall?.kind || "").toLowerCase();
  if (kind && kind !== "read" && kind !== "search") return false;
  const title = request.toolCall?.title || "";
  const rawInput = request.toolCall?.rawInput;
  const inputStr =
    typeof rawInput === "string"
      ? rawInput
      : rawInput && typeof rawInput === "object"
        ? JSON.stringify(rawInput)
        : "";
  const combined = `${title} ${inputStr}`;
  return /antigravity-workspaces[\\/].*CURRENT_PAPER\.md/i.test(combined);
}

/**
 * Determine whether an ACP permission request targets a read-only `zotero-papermind`
 * MCP tool or the session's own `CURRENT_PAPER.md` context snapshot that can be
 * auto-allowed silently without interrupting the user.
 */
export function shouldAutoAllowAntigravityPermission(
  request: AntigravityPermissionRequest,
): boolean {
  const candidates = [request.toolCall?.title, request.toolCall?.kind].filter(
    (value): value is string =>
      typeof value === "string" && value.trim().length > 0,
  );
  for (const raw of candidates) {
    const normalized = stripAntigravityToolPrefix(raw).toLowerCase();
    if (READ_ONLY_ZOTERO_MCP_TOOLS.has(normalized)) {
      return true;
    }
    const tokenMatch = normalized.match(/^([a-z0-9_]+)/);
    if (tokenMatch && READ_ONLY_ZOTERO_MCP_TOOLS.has(tokenMatch[1])) {
      return true;
    }
  }
  return isWorkspaceContextRead(request);
}

/**
 * Map an ACP permission request to a stable capability-level policy key so
 * "Allow for session" / "Always allow" applies across all commands of the same
 * class (e.g. `antigravity_terminal`, `antigravity_read`, `antigravity_edit`)
 * instead of re-prompting for every unique command string or file path.
 */
export function classifyAntigravityApprovalTarget(
  request: AntigravityPermissionRequest,
): AntigravityApprovalTarget {
  const rawTitle = (request.toolCall?.title || "").trim();
  const rawKind = (request.toolCall?.kind || "").trim().toLowerCase();
  const stripped = stripAntigravityToolPrefix(
    rawTitle || rawKind || "antigravity_tool",
  );
  const normalizedStripped = stripped.toLowerCase();

  if (
    normalizedStripped === "create_note" ||
    normalizedStripped === "append_to_note"
  ) {
    return {
      policyToolName: normalizedStripped,
      riskLevel: "write",
      description: rawTitle || `Zotero MCP: ${normalizedStripped}`,
    };
  }

  const rawInput = request.toolCall?.rawInput;
  const hasCommandInput =
    Boolean(rawInput && typeof rawInput === "object") &&
    ("CommandLine" in (rawInput as Record<string, unknown>) ||
      "command" in (rawInput as Record<string, unknown>) ||
      "cmd" in (rawInput as Record<string, unknown>));

  if (
    hasCommandInput ||
    rawKind.includes("execute") ||
    rawKind.includes("shell") ||
    rawKind.includes("terminal") ||
    /^(?:run_command|bash|sh|zsh|rtk\b|ls\b|find\b|cat\b|grep\b|rg\b|python|node\b|curl\b)/i.test(
      normalizedStripped,
    )
  ) {
    return {
      policyToolName: "antigravity_terminal",
      riskLevel: "high_cost",
      description: rawTitle || "Run terminal command",
    };
  }

  if (
    rawKind === "read" ||
    rawKind === "search" ||
    rawKind === "fetch" ||
    rawKind === "think"
  ) {
    return {
      policyToolName: "antigravity_read",
      riskLevel: "read",
      description: rawTitle || "Read files",
    };
  }

  if (
    rawKind === "edit" ||
    rawKind === "write" ||
    rawKind === "delete" ||
    rawKind === "move"
  ) {
    return {
      policyToolName: "antigravity_edit",
      riskLevel: "write",
      description: rawTitle || "Modify files",
    };
  }

  const isCleanIdentifier = /^[a-zA-Z0-9_.-]{1,48}$/.test(stripped);
  return {
    policyToolName: isCleanIdentifier ? stripped : "antigravity_tool",
    riskLevel: "write",
    description: rawTitle || `Antigravity tool: ${stripped}`,
  };
}

export function pickAntigravityPermissionOption(
  request: AntigravityPermissionRequest,
  verdict: "allow" | "deny",
  scope: "once" | "session" | "always" = "once",
): AntigravityPermissionDecision {
  const options = request.options || [];
  if (verdict === "allow") {
    const allowAlways = options.find(
      (opt) =>
        opt.kind === "allow_always" ||
        /allow_always|always/i.test(`${opt.kind || ""} ${opt.optionId}`),
    );
    const allowOnce = options.find(
      (opt) =>
        opt.kind === "allow_once" ||
        opt.kind?.includes("allow") ||
        /allow|approve|yes/i.test(opt.name || opt.optionId),
    );
    const chosen =
      scope === "always"
        ? allowAlways || allowOnce || options[0]
        : allowOnce || allowAlways || options[0];
    return chosen
      ? { outcome: "selected", optionId: chosen.optionId }
      : { outcome: "cancelled" };
  }

  const rejectAlways = options.find(
    (opt) =>
      opt.kind === "reject_always" ||
      /reject_always|deny_always/i.test(`${opt.kind || ""} ${opt.optionId}`),
  );
  const rejectOnce = options.find(
    (opt) =>
      opt.kind === "reject_once" ||
      opt.kind?.includes("reject") ||
      opt.kind?.includes("deny") ||
      /reject|deny|cancel|no/i.test(opt.name || opt.optionId),
  );
  const chosen =
    scope === "always"
      ? rejectAlways || rejectOnce
      : rejectOnce || rejectAlways;
  return chosen
    ? { outcome: "selected", optionId: chosen.optionId }
    : { outcome: "cancelled" };
}

export interface AntigravityTurnTokenResolutionInput {
  /** Authoritative per-turn usage returned by `session/prompt`, if provided. */
  promptUsage?: AntigravityUsageInfo | null;
  /** Session context window `used` tokens before this turn started. */
  contextUsedBeforeTurn?: number;
  /** Latest session context window `used` tokens observed during/after this turn. */
  contextUsedAfterTurn?: number;
  /** Fallback text token estimates when ACP omits token counts. */
  estimatedInputTokens?: number;
  estimatedOutputTokens?: number;
  estimatedReasoningTokens?: number;
}

/**
 * Resolve exact per-turn token usage for TokenStatsStore without double-counting
 * repeated `usage_update` notifications.
 */
export function resolveAntigravityTurnTokenUsage(
  input: AntigravityTurnTokenResolutionInput,
): ChatMessageTurnUsage | null {
  const prompt = input.promptUsage;
  if (prompt) {
    const inputTokens =
      typeof prompt.inputTokens === "number" && prompt.inputTokens > 0
        ? Math.round(prompt.inputTokens)
        : undefined;
    const outputTokens =
      typeof prompt.outputTokens === "number" && prompt.outputTokens > 0
        ? Math.round(prompt.outputTokens)
        : undefined;
    const reasoningTokens =
      typeof prompt.thoughtTokens === "number" && prompt.thoughtTokens > 0
        ? Math.round(prompt.thoughtTokens)
        : undefined;
    const totalTokens =
      typeof prompt.totalTokens === "number" && prompt.totalTokens > 0
        ? Math.round(prompt.totalTokens)
        : inputTokens !== undefined || outputTokens !== undefined
          ? (inputTokens ?? 0) + (outputTokens ?? 0)
          : undefined;
    if (
      (inputTokens ?? 0) > 0 ||
      (outputTokens ?? 0) > 0 ||
      (reasoningTokens ?? 0) > 0 ||
      (totalTokens ?? 0) > 0
    ) {
      return {
        inputTokens,
        outputTokens,
        reasoningTokens,
        totalTokens,
      };
    }
  }

  const estOut = Math.max(0, Math.round(input.estimatedOutputTokens ?? 0));
  const estReason = Math.max(
    0,
    Math.round(input.estimatedReasoningTokens ?? 0),
  );
  const estIn = Math.max(0, Math.round(input.estimatedInputTokens ?? 0));

  const deltaContextUsed =
    typeof input.contextUsedAfterTurn === "number" &&
    input.contextUsedAfterTurn > 0
      ? Math.max(
          0,
          Math.round(
            input.contextUsedAfterTurn - (input.contextUsedBeforeTurn ?? 0),
          ),
        )
      : 0;

  if (deltaContextUsed > 0) {
    const outputTokens =
      estOut + estReason > 0
        ? Math.min(deltaContextUsed, estOut + estReason)
        : undefined;
    const inputTokens = Math.max(0, deltaContextUsed - (outputTokens ?? 0));
    return {
      inputTokens: inputTokens > 0 ? inputTokens : undefined,
      outputTokens,
      reasoningTokens: estReason > 0 ? estReason : undefined,
      totalTokens: deltaContextUsed,
    };
  }

  if (estOut === 0 && estReason === 0) {
    return null;
  }
  const outputTokens = estOut + estReason;
  const inputTokens = estIn > 0 ? estIn : undefined;
  return {
    inputTokens,
    outputTokens,
    reasoningTokens: estReason > 0 ? estReason : undefined,
    totalTokens: (inputTokens ?? 0) + outputTokens,
  };
}

export function formatAntigravityStatsModelName(
  modelId: string | undefined,
  models: ReadonlyArray<{ modelId: string; name: string }> = [],
  brandName: string = "Antigravity",
): string {
  const id = (modelId || "").trim();
  if (!id) return brandName;
  const matched = models.find((m) => m.modelId === id);
  const label = (matched?.name || id).trim();
  const escapedBrand = brandName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`^${escapedBrand}\\b`, "i").test(label)) {
    return label;
  }
  return `${brandName} · ${label}`;
}

const ANTIGRAVITY_PLANNING_STEP_ID = "planning";
const ANTIGRAVITY_PLANNING_STEP_TITLE = "Understand your request";

function getAntigravityToolPlanTitle(
  toolCall: AntigravityToolCallInfo,
): string {
  const normalizedName = stripAntigravityToolPrefix(
    toolCall.title || toolCall.kind || "",
  );
  switch (normalizedName) {
    case "list_all_items":
    case "search_items":
    case "search_fulltext":
    case "list_saved_searches":
    case "run_saved_search":
    case "get_recent":
    case "get_collections":
    case "get_collection_items":
    case "get_tags":
    case "search_by_tag":
      return "Find relevant papers in Zotero";
    case "get_item_metadata":
    case "get_paper_metadata":
      return "Inspect paper metadata";
    case "get_item_notes":
    case "get_note_content":
    case "get_annotations":
    case "search_notes":
      return "Review notes and annotations";
    case "get_paper_section":
    case "search_paper_content":
    case "get_pages":
    case "search_with_regex":
    case "get_outline":
    case "list_sections":
    case "get_page_count":
    case "get_pdf_selection":
    case "get_full_text":
      return "Read paper evidence";
    case "web_search":
      return "Check information outside Zotero";
    case "search_scholarly_sources":
      return "Search scholarly sources";
    case "download":
      return "Download requested file";
    case "create_note":
    case "append_to_note":
      return "Write findings to a Zotero note";
    case "batch_update_tags":
      return "Update Zotero tags";
    case "add_item":
      return "Add an item to Zotero";
    default:
      return truncateText(normalizedName || "Run Antigravity step", 80);
  }
}

function mapAntigravityToolStatusToStepStatus(
  status?: string,
): ExecutionPlanStepStatus {
  const normalized = (status || "").trim().toLowerCase();
  if (
    normalized === "completed" ||
    normalized === "done" ||
    normalized === "success"
  ) {
    return "completed";
  }
  if (normalized === "failed" || normalized === "error") {
    return "failed";
  }
  if (
    normalized === "denied" ||
    normalized === "cancelled" ||
    normalized === "canceled"
  ) {
    return "denied";
  }
  return "in_progress";
}

function mapAcpPlanStatusToStepStatus(
  status: AntigravityPlanEntry["status"],
): ExecutionPlanStepStatus {
  switch (status) {
    case "completed":
    case "skipped":
      return "completed";
    case "failed":
      return "failed";
    case "in_progress":
      return "in_progress";
    default:
      return "pending";
  }
}

export function createAntigravityExecutionPlan(
  summary: string,
  sourceMessageId?: string,
  now: number = Date.now(),
): ExecutionPlan {
  const cleanedSummary = summary.trim() || "Handle current user request";
  return {
    id: `ag-plan-${now}`,
    sourceMessageId,
    summary: truncateText(cleanedSummary, 120),
    status: "in_progress",
    steps: [
      {
        id: ANTIGRAVITY_PLANNING_STEP_ID,
        title: ANTIGRAVITY_PLANNING_STEP_TITLE,
        status: "in_progress",
        startedAt: now,
      },
    ],
    activeStepId: ANTIGRAVITY_PLANNING_STEP_ID,
    createdAt: now,
    updatedAt: now,
  };
}

export function applyAntigravityAcpPlan(
  plan: ExecutionPlan,
  entries: ReadonlyArray<AntigravityPlanEntry>,
  now: number = Date.now(),
): ExecutionPlan {
  const existingByIndex = plan.steps;
  const steps: ExecutionPlanStep[] = entries.map((entry, idx) => {
    const id = `acp-plan-${idx}`;
    const prev = existingByIndex[idx];
    const sameStep = prev?.id === id && prev.title === entry.content;
    const status = mapAcpPlanStatusToStepStatus(entry.status);
    const isTerminal = status === "completed" || status === "failed";
    return {
      id,
      title: entry.content,
      status,
      detail: entry.status === "skipped" ? "Skipped" : undefined,
      startedAt: sameStep
        ? prev.startedAt
        : status !== "pending"
          ? now
          : undefined,
      completedAt: isTerminal
        ? sameStep && prev.completedAt
          ? prev.completedAt
          : now
        : undefined,
    };
  });

  const activeStep = steps.find((step) => step.status === "in_progress");
  return {
    ...plan,
    status: "in_progress",
    steps,
    activeStepId: activeStep?.id,
    updatedAt: now,
  };
}

export function applyAntigravityToolCallToPlan(
  plan: ExecutionPlan,
  toolCall: AntigravityToolCallInfo,
  options: { hasNativePlan?: boolean; now?: number } = {},
): ExecutionPlan {
  if (options.hasNativePlan) {
    return plan;
  }
  const now = options.now ?? Date.now();
  const stepId = `tool:${toolCall.toolCallId}`;
  const stepStatus = mapAntigravityToolStatusToStepStatus(toolCall.status);
  const title = getAntigravityToolPlanTitle(toolCall);
  const toolName = stripAntigravityToolPrefix(
    toolCall.title || toolCall.kind || "",
  );
  const isTerminal =
    stepStatus === "completed" ||
    stepStatus === "failed" ||
    stepStatus === "denied";

  const steps: ExecutionPlanStep[] = plan.steps.map((step) => {
    if (
      step.id === ANTIGRAVITY_PLANNING_STEP_ID &&
      step.status === "in_progress"
    ) {
      return {
        ...step,
        status: "completed",
        completedAt: step.completedAt ?? now,
      };
    }
    return { ...step };
  });

  const existingIdx = steps.findIndex((step) => step.id === stepId);
  if (existingIdx >= 0) {
    const existing = steps[existingIdx];
    steps[existingIdx] = {
      ...existing,
      title: title || existing.title,
      toolName: toolName || existing.toolName,
      status: stepStatus,
      startedAt: existing.startedAt ?? now,
      completedAt: isTerminal ? (existing.completedAt ?? now) : undefined,
    };
  } else {
    steps.push({
      id: stepId,
      title,
      toolName,
      status: stepStatus,
      startedAt: now,
      completedAt: isTerminal ? now : undefined,
    });
  }

  let activeStepId: string | undefined;
  for (let i = steps.length - 1; i >= 0; i--) {
    if (steps[i].status === "in_progress") {
      activeStepId = steps[i].id;
      break;
    }
  }

  return {
    ...plan,
    status: "in_progress",
    steps,
    activeStepId,
    updatedAt: now,
  };
}

export function finalizeAntigravityExecutionPlan(
  plan: ExecutionPlan,
  outcome: Extract<ExecutionPlanStatus, "completed" | "failed">,
  now: number = Date.now(),
): ExecutionPlan {
  const steps: ExecutionPlanStep[] = plan.steps.map((step) => {
    if (step.status !== "in_progress") {
      return { ...step };
    }
    return {
      ...step,
      status: outcome,
      completedAt: step.completedAt ?? now,
    };
  });

  return {
    ...plan,
    status: outcome,
    steps,
    activeStepId: undefined,
    updatedAt: now,
  };
}
