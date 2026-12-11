/**
 * ChatManager - 聊天会话管理核心类
 *
 * 职责:
 * 1. 管理独立的聊天会话 (session 独立于 item)
 * 2. 处理消息发送和接收
 * 3. 跟踪当前活动的 item，在切换时插入 system-notice
 * 4. 动态调整工具列表和 system prompt
 */

import type {
  AgentRuntimeEvent,
  ChatMessage,
  ChatMessageStreamingState,
  ChatSession,
  ExecutionPlan,
  PresentationToolCardArtifact,
  SendMessageOptions,
  StreamCallbacks,
  SessionMeta,
} from "../../types/chat";
import type {
  ToolApprovalRequest,
  ToolApprovalResolution,
  ToolDefinition,
  ToolPermissionDecision,
  RequestUserInputResponse,
} from "../../types/tool";
import type {
  ToolCallingProvider,
  AIProvider,
  PdfAttachment,
  ToolCallingOptions,
} from "../../types/provider";
import { buildUserMessageContent } from "./user-message-content";
import type { PresentationCardProgress } from "../presentation/contracts";
import {
  MissingActiveSessionError,
  SessionLoadError,
  SessionStorageService,
} from "./SessionStorageService";
import { PdfExtractor } from "./PdfExtractor";
import {
  buildSessionContextUsageMessages,
  getContextManager,
  estimateRequestTokens,
  estimateTextTokens,
  assertRequestFitsContext,
} from "./ContextManager";
import {
  generateAgentRuntimeContextPrompt,
  getPdfToolManager,
} from "./pdf-tools";
import type { PresentationToolPromptMode } from "./pdf-tools/promptGenerator";
import {
  getToolPermissionManager,
  type ToolApprovalObserver,
} from "./tool-permissions";
import { getToolScheduler } from "./tool-scheduler";
import { getSkillRegistry, type SelectedPaperChatSkill } from "./skills";
import { getSessionArtifactStore } from "./session-artifacts";
import { getProviderManager } from "../providers";
import type { ProviderRetryOptions } from "../providers/ProviderManager";
import {
  applyAntigravityAcpPlan,
  applyAntigravityToolCallToPlan,
  classifyAntigravityApprovalTarget,
  createAntigravityExecutionPlan,
  finalizeAntigravityExecutionPlan,
  formatAntigravityStatsModelName,
  getAntigravityService,
  mergeAntigravityToolCallUpdate,
  pickAntigravityPermissionOption,
  renderAntigravityContentSegments,
  resolveAntigravityTurnTokenUsage,
  shouldAutoAllowAntigravityPermission,
  type AntigravityContentSegment,
  type AntigravityUsageInfo,
} from "../antigravity";
import { getCodexService } from "../codex";
import { getString } from "../../utils/locale";
import { getPref } from "../../utils/prefs";
import {
  createAbortController,
  isAbortRequested,
  type ManagedAbortController,
} from "../../utils/abort";
import {
  getErrorMessage,
  getItemTitleSmart,
  generateTimestampId,
} from "../../utils/common";
import { applyTurnTokenUsage } from "../../utils/apiUsage";
import { recordTokenUsage } from "../token-stats/TokenStatsStore";
import {
  FailureTurnHandler,
  clearRetryableFailureState,
  selectMoreSubstantialSnapshot,
  type FailedAssistantSnapshot,
} from "./FailureTurnHandler";
import { ToolApprovalCoordinator } from "./ToolApprovalCoordinator";
import { resolveConversationTurnSlice } from "./conversation-turn";
import {
  createInterruptedAssistantContextMessage,
  stripPendingAndIncompleteToolCallContent,
} from "./interrupted-message";
import { isTerminalPresentationArtifact } from "./presentation-artifacts";
import { saveDebugContextSnapshot } from "./DebugContextExporter";
import { MemoryManager } from "./memory/MemoryManager";
import { SessionTitleService } from "./SessionTitleService";
import {
  cloneHistoryThroughAssistantMessage,
  collectForkArtifactIds,
  resolveForkItemKey,
} from "./session-fork";
import {
  collectTrustedSourceTargets,
  normalizeSourceItemKeys,
  sanitizeSourceGroupTargets,
} from "./note-source-provenance";
import {
  buildNoteSummaryRuntimeInstruction,
  type NoteSummaryContext,
} from "./note-summary-destination";
import { sanitizeEvidenceReferences } from "./evidence";
import {
  applyQuotedMessagesToModelRequest,
  normalizeQuotedMessageRefs,
} from "./quoted-messages";
import {
  AgentRuntime,
  removeApiOnlyModelContextMessagesForTurn,
  retainCompletedApiOnlyModelContextMessagesForTurn,
} from "./agent-runtime/AgentRuntime";
import { normalizeAgentMaxPlanningIterations } from "./agent-runtime/IterationLimitConfig";
import {
  countHostedWebSearchResults,
  createToolBudgetState,
  getToolBudgetLimits,
} from "./tool-budget/ToolBudgetPolicy";
import { isAbortError, SessionRunInvalidatedError } from "./errors";
import { ANALYTICS_EVENTS, getAnalyticsService } from "../analytics";
import { providerSupportsToolCalling } from "../providers/provider-capabilities";
import { configureOpenAIResponsesProviderForSession } from "../providers/openai-responses-routing";
import type {
  ChatHistoryMessagePage,
  ChatHistorySearchPage,
  SearchHistoryGroupsRequest,
  SearchHistorySessionMatchesRequest,
} from "./search/SearchTypes";
import {
  createPendingSearchScopeTools,
  filterSearchToolsForScope,
  findCompletedSearchScope,
  getSearchToolPromptMode,
  type SearchScopeGateConfig,
  type SearchToolPromptMode,
  type SelectedSearchScope,
} from "./agent-runtime/SearchScopeGate";
import {
  buildCacheCheckpointMessage,
  buildRuntimeContextMessage,
} from "./prompt-cache-messages";
import {
  MAX_SCOPE_ITEMS,
  isLibraryWideSession,
  resolveScopedPapers,
  type SessionScope,
} from "./session-scope";
import type { PresentationLaunchAuthorization } from "../presentation/PresentationLaunchAuthorization";
import { isIssuedPresentationLaunchAuthorization } from "../presentation/PresentationLaunchAuthorization";
import type { PresentationToolLaunchSession } from "../presentation/PresentationToolLaunchSession";
// V1 migration now handled by migrateToSQLite.ts at startup

const SUPPRESS_AUTOMATIC_RETRY = "paperChatSuppressAutomaticRetry";

type RetryGuardedError = Error & {
  [SUPPRESS_AUTOMATIC_RETRY]?: boolean;
};

type InternalSendMessageOptions = SendMessageOptions & {
  item?: Zotero.Item | null;
  resumeFailedTurn?: boolean;
  reuseUserMessageId?: string;
  reuseAssistantMessageId?: string;
  editExistingUserMessage?: boolean;
  targetSession?: ChatSession;
  requireTargetSessionActive?: boolean;
  allowedToolNames?: readonly string[];
  lockedToolItemKey?: string;
  modelRequestContent?: string;
  trustedSourceItemKeys?: readonly string[];
  noteSummaryContext?: NoteSummaryContext;
  presentationAuthorization?: PresentationLaunchAuthorization;
  onAssistantMessageCreated?: (location: {
    sessionId: string;
    assistantMessageId: string;
  }) => void;
};

function hasValidPresentationAuthorization(
  authorization: InternalSendMessageOptions["presentationAuthorization"],
  item: Zotero.Item | null | undefined,
): boolean {
  return (
    isIssuedPresentationLaunchAuthorization(authorization) &&
    !!item?.key &&
    Number.isSafeInteger(item.libraryID) &&
    authorization.source.itemKey === item.key &&
    authorization.source.libraryID === item.libraryID
  );
}

/**
 * Type guard: check if provider supports streaming tool calling
 */
function providerSupportsStreamingToolCalling(
  provider: AIProvider,
): provider is AIProvider &
  ToolCallingProvider & {
    streamChatCompletionWithTools: NonNullable<
      ToolCallingProvider["streamChatCompletionWithTools"]
    >;
  } {
  return (
    providerSupportsToolCalling(provider) &&
    "streamChatCompletionWithTools" in provider &&
    typeof provider.streamChatCompletionWithTools === "function"
  );
}

function isDeepSeekToolPromptCacheTarget(provider: AIProvider): boolean {
  return provider.config.id.toLowerCase() === "deepseek";
}

function buildStableToolCatalogForPromptCache(tools: ToolDefinition[]): string {
  const lines = [
    "=== STABLE TOOL CATALOG FOR PROMPT CACHE ===",
    "The structured tools field remains authoritative. This stable catalog duplicates tool schemas so providers with prefix-only prompt caches can reuse the large, unchanged tool context before dynamic conversation messages.",
  ];
  for (const tool of tools) {
    const fn = tool.function;
    if (fn.name === "request_presentation" || fn.name === "presentation") {
      // The guarded handoff intentionally swaps these two tools within one
      // turn. Keep both out of the duplicated cache catalog so the stable
      // prefix never contradicts the authoritative structured tools field.
      continue;
    }
    lines.push(`\nTool: ${fn.name}`);
    lines.push(`Description: ${fn.description}`);
    lines.push(`Parameters: ${JSON.stringify(fn.parameters)}`);
  }
  return lines.join("\n");
}

function getPresentationToolPromptMode(
  tools: readonly ToolDefinition[],
): PresentationToolPromptMode {
  if (tools.some((tool) => tool.function.name === "presentation")) {
    return "private";
  }
  if (tools.some((tool) => tool.function.name === "request_presentation")) {
    return "launcher";
  }
  return "unavailable";
}

export type ConversationDeletionListener = (
  sessionId: string,
  deletedMessageIds?: ReadonlySet<string>,
) => void;

export class ChatManager {
  private sessionStorage: SessionStorageService;
  private failureTurnHandler: FailureTurnHandler;
  private pdfExtractor: PdfExtractor;
  private currentSession: ChatSession | null = null;
  private currentItemKey: string | null = null;
  private currentItemLibraryID: number | null = null;
  private initialized: boolean = false;
  private initPromise: Promise<void> | null = null;
  private sessionNavigationQueue: Promise<void> = Promise.resolve();
  private readonly conversationDeletionListeners =
    new Set<ConversationDeletionListener>();

  // Sessions that currently have an in-flight send/stream operation.
  // switchSession() reuses these objects instead of loading from DB,
  // so that isSessionActive() returns true and UI updates resume
  // when the user switches back to a session that is still streaming.
  private streamingSessions = new Map<string, ChatSession>();
  private sessionRunCounters = new Map<string, number>();
  private activeSessionRunIds = new Map<string, number>();
  private activeSessionAbortControllers = new Map<
    string,
    ManagedAbortController
  >();
  private memoryManager: MemoryManager;
  private sessionTitleService: SessionTitleService;
  private agentRuntime: AgentRuntime;

  // UI回调
  private onMessageUpdate?: (messages: ChatMessage[]) => void;
  private onStreamingUpdate?: (content: string, messageId: string) => void;
  private onReasoningUpdate?: (
    reasoning: string,
    messageId: string,
    reasoningTokens?: number,
  ) => void;
  private onError?: (error: Error) => void;
  private onPdfAttached?: () => void;
  private onMessageComplete?: () => void;
  private onExecutionPlanUpdate?: (plan?: ExecutionPlan) => void;
  private onSessionListUpdate?: () => void | Promise<void>;
  private onRuntimeEvent?: (event: AgentRuntimeEvent) => void;
  private approvalObserver: ToolApprovalObserver;

  constructor() {
    this.sessionStorage = new SessionStorageService();
    this.failureTurnHandler = new FailureTurnHandler(() => this.sessionStorage);
    this.pdfExtractor = new PdfExtractor();
    this.memoryManager = new MemoryManager(this.sessionStorage);
    this.sessionTitleService = new SessionTitleService();
    this.agentRuntime = new AgentRuntime(
      this.sessionStorage,
      {
        isSessionActive: (session) => this.isSessionActive(session),
        isSessionTracked: (session, runId) =>
          this.isSessionTracked(session, runId),
        onStreamingUpdate: (content, messageId) =>
          this.onStreamingUpdate?.(content, messageId),
        onReasoningUpdate: (reasoning, messageId, reasoningTokens) =>
          this.onReasoningUpdate?.(reasoning, messageId, reasoningTokens),
        onMessageUpdate: (messages) => this.onMessageUpdate?.(messages),
        onPdfAttached: () => this.onPdfAttached?.(),
        onMessageComplete: () => this.onMessageComplete?.(),
        onExecutionPlanUpdate: (plan) => this.onExecutionPlanUpdate?.(plan),
        onRuntimeEvent: (event) => this.onRuntimeEvent?.(event),
        formatToolCallCard: (toolName, args, status, resultPreview, options) =>
          this.formatToolCallCard(
            toolName,
            args,
            status,
            resultPreview,
            options,
          ),
        generateId: () => this.generateId(),
      },
      getToolScheduler(),
    );
    this.approvalObserver = {
      onApprovalRequested: (approvalRequest) => {
        this.handleApprovalRequested(approvalRequest);
      },
      onApprovalResolved: (approvalRequest, decision) => {
        this.handleApprovalResolved(approvalRequest, decision);
      },
    };
    getToolPermissionManager().addApprovalObserver(this.approvalObserver);
  }

  /**
   * 初始化 ChatManager
   */
  async init(): Promise<void> {
    if (this.initialized && this.currentSession) return;
    if (this.initPromise) return this.initPromise;

    const run = (async () => {
      // 初始化存储服务 (migration + task recovery handled at startup in hooks.ts)
      await this.sessionStorage.init();

      // 启动时复用草稿会话；如果上次活动会话已经开始聊天，则创建新的草稿。
      try {
        const activeSession = await this.sessionStorage.getActiveSession();
        this.currentSession =
          activeSession && this.isDraftSession(activeSession)
            ? activeSession
            : await this.sessionStorage.createSession();
      } catch (error) {
        if (error instanceof MissingActiveSessionError) {
          ztoolkit.log(
            "[ChatManager] Active session is missing, creating a fresh session:",
            error.message,
          );
          await this.sessionStorage.setActiveSession(null);
          this.currentSession = await this.sessionStorage.createSession();
        } else if (error instanceof SessionLoadError) {
          ztoolkit.log(
            "[ChatManager] Active session failed to load, resetting active session:",
            error.message,
          );
          this.onError?.(
            new Error(
              `Failed to load the active chat session: ${error.message}`,
            ),
          );
          await this.sessionStorage.setActiveSession(null);
          this.currentSession = await this.sessionStorage.createSession();
        } else {
          throw error;
        }
      }
      await this.sessionStorage.cleanupAbandonedDraftSessions();
      this.reconcileApprovalState(this.currentSession);
      this.reconcileUserInputRequestState(this.currentSession);
      this.applySessionItemContext(this.currentSession);

      this.initialized = true;
      ztoolkit.log("[ChatManager] Initialized");

      // On startup, only re-extract if the session has grown since last extraction.
      // Skip the neverExtracted path to avoid a surprise API call on every Zotero open.
      this.memoryManager.onSessionReady(this.currentSession);
    })().finally(() => {
      if (this.initPromise === run) {
        this.initPromise = null;
      }
    });

    this.initPromise = run;
    return run;
  }

  /**
   * Get the active AI provider
   */
  private getActiveProvider() {
    return getProviderManager().getActiveProvider();
  }

  private getToolDefinitionsForProvider(
    provider: AIProvider | null | undefined,
    hasCurrentItem: boolean,
    searchScope?: SelectedSearchScope,
    options: {
      includePresentation?: boolean;
      includePresentationLauncher?: boolean;
    } = {},
  ): ToolDefinition[] {
    const supportsHostedWebSearch =
      provider?.supportsHostedWebSearch?.() === true;
    return filterSearchToolsForScope({
      tools: getPdfToolManager().getToolDefinitions(hasCurrentItem, options),
      supportsHostedWebSearch,
      scope: searchScope,
    })
      .slice()
      .sort((left, right) =>
        left.function.name.localeCompare(right.function.name),
      );
  }

  private buildToolCallingStableSystemPrompt(params: {
    paperStructure?: Awaited<
      ReturnType<typeof getPdfToolManager.prototype.extractAndParsePaper>
    >;
    hasCurrentItem: boolean;
    item?: Zotero.Item;
    searchToolMode?: SearchToolPromptMode;
    presentationToolMode?: PresentationToolPromptMode;
  }): string {
    const {
      paperStructure,
      hasCurrentItem,
      item,
      searchToolMode,
      presentationToolMode,
    } = params;
    const pdfToolManager = getPdfToolManager();

    return pdfToolManager.generatePaperContextPrompt(
      paperStructure || undefined,
      hasCurrentItem ? item?.key : undefined,
      hasCurrentItem && item ? getItemTitleSmart(item) : undefined,
      hasCurrentItem,
      undefined,
      undefined,
      searchToolMode,
      presentationToolMode,
    );
  }

  private async selectWorkflowSkills(params: {
    lastUserMessage?: ChatMessage;
    item?: Zotero.Item | null;
  }): Promise<SelectedPaperChatSkill[]> {
    const queryParts = [params.lastUserMessage?.content || ""];
    if (params.item) {
      queryParts.push(getItemTitleSmart(params.item));
    }
    return getSkillRegistry().selectSkills(queryParts.join("\n"));
  }

  private buildToolCallingRuntimeSystemPrompt(params: {
    memoryContext?: string;
    selectedSkills?: SelectedPaperChatSkill[];
    searchScope?: SelectedSearchScope;
    searchToolMode?: SearchToolPromptMode;
    sendingSession: ChatSession;
    runtimeState?: {
      currentIteration?: number;
      remainingIterations?: number;
      maxIterations: number;
      forceFinalAnswer: boolean;
    };
  }): string {
    const {
      memoryContext,
      selectedSkills,
      searchScope,
      searchToolMode,
      sendingSession,
      runtimeState,
    } = params;
    const allToolResults = sendingSession.toolExecutionState?.results || [];
    const recentToolResults = allToolResults.slice(-5);
    const hardIterationLimit =
      runtimeState?.maxIterations ??
      normalizeAgentMaxPlanningIterations(
        getPref("agentMaxPlanningIterations") as number | undefined,
      );
    const toolBudgetLimits = getToolBudgetLimits(hardIterationLimit);
    const toolBudgetState = createToolBudgetState(allToolResults);

    return generateAgentRuntimeContextPrompt(memoryContext, {
      executionPlan: sendingSession.executionPlan,
      scopedPapers: resolveScopedPapers(sendingSession.scopeItemKeys),
      scopeLabel: sendingSession.scopeLabel,
      libraryScope: isLibraryWideSession(sendingSession),
      recentToolResults,
      selectedSkills,
      searchScope,
      searchToolMode,
      runtimeLimits: {
        hardIterationLimit,
        currentIteration: runtimeState?.currentIteration,
        remainingIterations: runtimeState?.remainingIterations,
        forceFinalAnswer: runtimeState?.forceFinalAnswer,
      },
      toolBudget: {
        webSearchUsed: toolBudgetState.webSearchCalls,
        webSearchRemaining: Math.max(
          0,
          toolBudgetLimits.maxWebSearchCallsPerTurn -
            toolBudgetState.webSearchCalls,
        ),
        webSearchLimit: toolBudgetLimits.maxWebSearchCallsPerTurn,
        getFullTextUsed: toolBudgetState.getFullTextCalls,
        getFullTextRemaining: Math.max(
          0,
          toolBudgetLimits.maxFullTextCallsPerTurn -
            toolBudgetState.getFullTextCalls,
        ),
        getFullTextLimit: toolBudgetLimits.maxFullTextCallsPerTurn,
      },
    });
  }

  /**
   * 检查错误是否为认证错误 (401/403 或令牌相关错误)
   */
  private createProviderRetryOptions(
    abortSignal?: AbortSignal,
  ): ProviderRetryOptions {
    return {
      abortSignal,
      shouldRetry: async (error) => {
        if ((error as RetryGuardedError)[SUPPRESS_AUTOMATIC_RETRY] === true) {
          return false;
        }
        return getProviderManager().isRetryableError(error);
      },
    };
  }

  private async insertSystemNotice(
    session: ChatSession,
    content: string,
    options?: { notify?: boolean },
  ): Promise<ChatMessage> {
    const notice: ChatMessage = {
      id: this.generateId(),
      role: "system",
      content,
      timestamp: Date.now(),
      isSystemNotice: true,
    };

    session.messages.push(notice);
    try {
      await this.sessionStorage.insertMessage(session.id, notice);
    } catch (error) {
      const noticeIndex = session.messages.findIndex(
        (message) => message.id === notice.id,
      );
      if (noticeIndex >= 0) {
        session.messages.splice(noticeIndex, 1);
      }
      throw error;
    }
    if (options?.notify !== false && this.isSessionActive(session)) {
      try {
        this.onMessageUpdate?.(session.messages);
      } catch (error) {
        ztoolkit.log(
          "[ChatManager] Failed to render persisted system notice:",
          getErrorMessage(error),
        );
      }
    }
    return notice;
  }

  private getSessionItem(session: ChatSession): Zotero.Item | null {
    const itemKey = session.lastActiveItemKey;
    if (!itemKey) {
      return null;
    }

    const libraryID =
      session.lastActiveItemLibraryID ?? Zotero.Libraries.userLibraryID;
    return (
      (Zotero.Items.getByLibraryAndKey(libraryID, itemKey) as
        | Zotero.Item
        | false) || null
    );
  }

  /**
   * Check if the given session is still the active/displayed session.
   * Used to guard UI callbacks so we don't update the UI for a session
   * the user has navigated away from.
   */
  private isSessionActive(session: ChatSession): boolean {
    return this.currentSession === session;
  }

  /**
   * Check whether a session object is still the authoritative in-memory
   * instance for its session id. Clearing/deleting a session replaces or
   * detaches the old object so late async callbacks can be ignored.
   */
  private isSessionTracked(session: ChatSession, runId?: number): boolean {
    const hasSessionRef =
      this.currentSession === session ||
      this.streamingSessions.get(session.id) === session;
    if (!hasSessionRef) {
      return false;
    }
    if (runId === undefined) {
      return true;
    }
    return this.activeSessionRunIds.get(session.id) === runId;
  }

  private beginSessionRun(session: ChatSession): {
    runId: number;
    abortSignal?: AbortSignal;
  } {
    const nextRunId = (this.sessionRunCounters.get(session.id) || 0) + 1;
    const abortController = createAbortController();
    this.sessionRunCounters.set(session.id, nextRunId);
    this.activeSessionRunIds.set(session.id, nextRunId);
    this.activeSessionAbortControllers.set(session.id, abortController);
    this.streamingSessions.set(session.id, session);
    return {
      runId: nextRunId,
      abortSignal: abortController.signal,
    };
  }

  private completeSessionRun(session: ChatSession, runId: number): void {
    if (this.activeSessionRunIds.get(session.id) !== runId) {
      return;
    }
    this.activeSessionRunIds.delete(session.id);
    this.activeSessionAbortControllers.delete(session.id);
    this.streamingSessions.delete(session.id);
  }

  private invalidateSessionRun(
    sessionId: string,
    options?: { abort?: boolean },
  ): void {
    const abortController = this.activeSessionAbortControllers.get(sessionId);
    this.activeSessionRunIds.delete(sessionId);
    this.activeSessionAbortControllers.delete(sessionId);
    this.streamingSessions.delete(sessionId);

    if (options?.abort) {
      abortController?.abort();
    }
  }

  private ensureTrackedRun(session: ChatSession, runId: number): void {
    if (!this.isSessionTracked(session, runId)) {
      throw new SessionRunInvalidatedError();
    }
  }

  /**
   * 设置UI回调
   */
  setCallbacks(callbacks: {
    onMessageUpdate?: (messages: ChatMessage[]) => void;
    onStreamingUpdate?: (content: string, messageId: string) => void;
    onReasoningUpdate?: (
      reasoning: string,
      messageId: string,
      reasoningTokens?: number,
    ) => void;
    onError?: (error: Error) => void;
    onPdfAttached?: () => void;
    onMessageComplete?: () => void;
    onExecutionPlanUpdate?: (plan?: ExecutionPlan) => void;
    onRuntimeEvent?: (event: AgentRuntimeEvent) => void;
  }): void {
    this.onMessageUpdate = callbacks.onMessageUpdate;
    this.onStreamingUpdate = callbacks.onStreamingUpdate;
    this.onReasoningUpdate = callbacks.onReasoningUpdate;
    this.onError = callbacks.onError;
    this.onPdfAttached = callbacks.onPdfAttached;
    this.onMessageComplete = callbacks.onMessageComplete;
    this.onExecutionPlanUpdate = callbacks.onExecutionPlanUpdate;
    this.onRuntimeEvent = callbacks.onRuntimeEvent;
  }

  setSessionListUpdateCallback(
    callback?: () => void | Promise<void>,
  ): () => void {
    this.onSessionListUpdate = callback;
    return () => {
      if (this.onSessionListUpdate === callback)
        this.onSessionListUpdate = undefined;
    };
  }

  private notifySessionListUpdated(): void {
    if (!this.onSessionListUpdate) {
      return;
    }
    Promise.resolve(this.onSessionListUpdate()).catch((error) => {
      ztoolkit.log(
        "[ChatManager] Failed to handle session list update:",
        getErrorMessage(error),
      );
    });
  }

  private enqueueSessionNavigation<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.sessionNavigationQueue ?? Promise.resolve();
    const result = previous.then(operation, operation);
    this.sessionNavigationQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /**
   * 设置当前活动的 Item Key (单文档模式，向后兼容)
   */
  setCurrentItemKey(itemKey: string | null, libraryID?: number | null): void {
    this.currentItemKey = itemKey;
    this.currentItemLibraryID =
      itemKey && Number.isSafeInteger(libraryID)
        ? libraryID!
        : itemKey
          ? (Zotero.Libraries?.userLibraryID ?? null)
          : null;
    getPdfToolManager().setCurrentItemKey(itemKey);
  }

  /**
   * 获取当前活动的 Item Key (单文档模式)
   */
  getCurrentItemKey(): string | null {
    return this.currentItemKey;
  }

  /**
   * 获取当前活动会话
   */
  getActiveSession(): ChatSession | null {
    return this.currentSession;
  }

  async exportCurrentDebugContext(item?: Zotero.Item | null): Promise<string> {
    const session = this.currentSession;
    if (!session) {
      throw new Error("No active chat session to export.");
    }

    const provider = this.getActiveProvider();
    const supportsToolCalling = provider
      ? providerSupportsToolCalling(provider)
      : false;
    const providerConfig = provider?.config;
    const providerModel = providerConfig?.defaultModel;
    const providerSystemPrompt =
      providerConfig && "systemPrompt" in providerConfig
        ? providerConfig.systemPrompt
        : undefined;

    const messagesForApi = buildSessionContextUsageMessages(session);

    const withProviderSystemPrompt = (
      messages: ChatMessage[],
    ): ChatMessage[] => {
      if (!providerSystemPrompt) {
        return messages;
      }
      return [
        {
          id: "provider-system-prompt",
          role: "system",
          content: providerSystemPrompt,
          timestamp: Date.now(),
        },
        ...messages,
      ];
    };

    let messagesWithContext = withProviderSystemPrompt(messagesForApi);
    let paperContextPrompt: string | undefined;
    let runtimeContextPrompt: string | undefined;
    let toolDefinitions: ToolDefinition[] | undefined;

    if (supportsToolCalling) {
      const hasCurrentItem = !!item?.key && !!item.id;
      const pdfToolManager = getPdfToolManager();
      toolDefinitions = this.getToolDefinitionsForProvider(
        provider,
        hasCurrentItem,
        undefined,
        {
          includePresentationLauncher: false,
        },
      );
      const searchScopeGateEnabled =
        provider?.supportsHostedWebSearch?.() === true;
      if (searchScopeGateEnabled) {
        toolDefinitions = createPendingSearchScopeTools(toolDefinitions);
      }
      const paperStructure = hasCurrentItem
        ? await pdfToolManager.extractAndParsePaper(
            item.key,
            false,
            item.libraryID,
          )
        : undefined;
      const lastUserMessage = messagesForApi
        .filter((message) => message.role === "user")
        .at(-1);
      const memoryContext = await this.memoryManager.buildPromptContext(
        lastUserMessage?.content,
      );
      const selectedSkills = await this.selectWorkflowSkills({
        lastUserMessage,
        item: hasCurrentItem ? item : undefined,
      });

      paperContextPrompt = this.buildToolCallingStableSystemPrompt({
        paperStructure,
        hasCurrentItem,
        item: hasCurrentItem ? item : undefined,
        searchToolMode: getSearchToolPromptMode(
          toolDefinitions,
          searchScopeGateEnabled,
        ),
        presentationToolMode: getPresentationToolPromptMode(toolDefinitions),
      });
      runtimeContextPrompt = this.buildToolCallingRuntimeSystemPrompt({
        memoryContext,
        selectedSkills,
        sendingSession: session,
        runtimeState: {
          maxIterations: normalizeAgentMaxPlanningIterations(
            getPref("agentMaxPlanningIterations") as number | undefined,
          ),
          forceFinalAnswer: false,
        },
      });

      messagesWithContext = withProviderSystemPrompt([
        {
          id: "paper-context",
          role: "system",
          content: paperContextPrompt,
          timestamp: Date.now(),
        },
        ...messagesForApi,
        buildCacheCheckpointMessage(),
        buildRuntimeContextMessage(runtimeContextPrompt),
      ]);
    }

    return saveDebugContextSnapshot({
      session,
      provider: {
        id: providerConfig?.id,
        type: providerConfig?.type,
        model: providerModel,
        supportsToolCalling,
      },
      currentItem: item,
      filteredMessages: messagesForApi,
      messagesWithContext,
      providerSystemPrompt,
      paperContextPrompt,
      runtimeContextPrompt,
      toolDefinitions,
    });
  }

  listPendingToolApprovals(sessionId?: string): ToolApprovalRequest[] {
    return getToolPermissionManager().listPendingApprovals(
      sessionId ?? this.currentSession?.id,
    );
  }

  resolveToolApprovalRequest(
    requestId: string,
    resolution: ToolApprovalResolution,
  ): ToolPermissionDecision | null {
    return getToolPermissionManager().resolveApprovalRequest(
      requestId,
      resolution,
    );
  }

  resolveUserInputRequest(
    requestId: string,
    response: RequestUserInputResponse,
  ): boolean {
    return this.agentRuntime.resolveUserInputRequest(requestId, response);
  }

  /**
   * 创建新 session
   */
  /**
   * Start a fresh conversation scoped to a set of papers (a collection or a
   * manual multi-item selection) and announce the scope in the transcript.
   */
  async startScopedSession(scope: SessionScope): Promise<ChatSession> {
    await this.init();

    const session = await this.createNewSession();
    session.scopeItemKeys = scope.itemKeys;
    session.scopeLabel = scope.label;
    await this.sessionStorage.updateSessionMeta(session);

    const papers = resolveScopedPapers(scope.itemKeys);
    const notice = getString("chat-scope-notice", {
      args: { label: scope.label, count: papers.length },
    });
    await this.insertSystemNotice(
      session,
      scope.truncated
        ? `${notice} ${getString("chat-scope-truncated", {
            args: { max: MAX_SCOPE_ITEMS },
          })}`
        : notice,
    );
    return session;
  }

  async createNewSession(): Promise<ChatSession> {
    await this.init();
    return this.enqueueSessionNavigation(() => this.createNewSessionLocked());
  }

  /**
   * Create and activate a fresh, user-visible conversation for one paper.
   * Unlike createNewSession(), this never reuses the current draft.
   */
  async createItemSession(
    itemKey: string,
    title: string,
    libraryID?: number,
  ): Promise<ChatSession> {
    await this.init();
    return this.enqueueSessionNavigation(() =>
      this.createItemSessionLocked(itemKey, title, libraryID),
    );
  }

  /**
   * Activate the latest conversation for an item, or start a fresh one.
   */
  async activateSessionForItem(item: Zotero.Item): Promise<ChatSession> {
    await this.init();
    return this.enqueueSessionNavigation(() =>
      this.activateSessionForItemLocked(item),
    );
  }

  /** Keep library-wide conversations separate from paper/collection chats. */
  async activateLibrarySession(): Promise<ChatSession> {
    await this.init();
    return this.enqueueSessionNavigation(async () => {
      let session = this.currentSession;
      if (!session || !isLibraryWideSession(session)) {
        const sessionId =
          await this.sessionStorage.findLatestLibrarySessionId();
        session = sessionId ? await this.switchSessionLocked(sessionId) : null;
        if (!session || !isLibraryWideSession(session)) {
          session = await this.createNewSessionLocked(false);
        }
      }
      const label = getString("chat-context-library-label");
      if (session.scopeLabel !== label) {
        session.scopeLabel = label;
        await this.sessionStorage.updateSessionMeta(session);
      }
      this.applySessionItemContext(session);
      return session;
    });
  }

  private async createItemSessionLocked(
    itemKey: string,
    title: string,
    libraryID?: number,
  ): Promise<ChatSession> {
    const normalizedItemKey = itemKey.trim();
    const normalizedTitle = title.trim();
    if (!normalizedItemKey) {
      throw new Error("Cannot create a paper chat without an item key.");
    }
    if (!normalizedTitle) {
      throw new Error("Cannot create a paper chat without a title.");
    }

    const previousSession = this.currentSession;
    const sessionId = generateTimestampId();
    const now = Date.now();
    let session: ChatSession | null = null;

    try {
      session = await this.sessionStorage.createSession({
        sessionId,
        lastActiveItemKey: normalizedItemKey,
        lastActiveItemLibraryID: Number.isSafeInteger(libraryID)
          ? libraryID
          : undefined,
        title: normalizedTitle,
        titleSource: "user",
        titleEditedAt: now,
        activate: false,
      });
      await this.sessionStorage.setActiveSession(session.id);
    } catch (error) {
      if (session) {
        await this.sessionStorage
          .deleteSession(session.id)
          .catch(() => undefined);
      }
      throw error;
    }

    this.memoryManager.onBeforeSessionSwitch(previousSession, session.id);
    this.maybeGenerateSessionTitle(previousSession, session.id);
    this.currentSession = session;
    await this.sessionStorage.cleanupAbandonedDraftSessions();
    this.applySessionItemContext(session);
    this.reconcileApprovalState(session);
    this.reconcileUserInputRequestState(session);
    this.onMessageUpdate?.(session.messages);
    this.onExecutionPlanUpdate?.(session.executionPlan);
    this.notifySessionListUpdated();
    return session;
  }

  private async activateSessionForItemLocked(
    item: Zotero.Item,
  ): Promise<ChatSession> {
    const itemKey = item.key;
    const libraryID = Number.isSafeInteger(item.libraryID)
      ? item.libraryID
      : Zotero.Libraries.userLibraryID;
    const userLibraryID = Zotero.Libraries.userLibraryID;
    const current = this.currentSession;

    if (
      current &&
      current.lastActiveItemKey === itemKey &&
      (current.lastActiveItemLibraryID ?? userLibraryID) === libraryID
    ) {
      this.applySessionItemContext(current);
      return current;
    }

    const existingSessionId =
      await this.sessionStorage.findLatestSessionIdForItem(itemKey, libraryID);
    if (existingSessionId) {
      const session = await this.switchSessionLocked(existingSessionId);
      if (session) {
        return session;
      }
    }

    return this.createItemSessionLocked(
      itemKey,
      getItemTitleSmart(item) || itemKey,
      libraryID,
    );
  }

  private async createNewSessionLocked(
    reuseDraft = true,
  ): Promise<ChatSession> {
    const previousSession = this.currentSession;
    if (reuseDraft && previousSession && this.isDraftSession(previousSession)) {
      await this.sessionStorage.cleanupAbandonedDraftSessions();
      return previousSession;
    }
    this.memoryManager.onBeforeSessionSwitch(previousSession, "");
    this.maybeGenerateSessionTitle(previousSession);
    this.currentSession = await this.sessionStorage.createSession();
    await this.sessionStorage.cleanupAbandonedDraftSessions();
    this.applySessionItemContext(this.currentSession);
    this.reconcileApprovalState(this.currentSession);
    this.reconcileUserInputRequestState(this.currentSession);
    return this.currentSession;
  }

  /**
   * Start a new session with the complete history through a completed AI
   * message. The source session remains untouched.
   */
  async forkCurrentSessionAtMessage(
    assistantMessageId: string,
  ): Promise<ChatSession> {
    await this.init();

    const sourceSession = this.currentSession;
    if (!sourceSession) {
      throw new Error("No active chat session to continue from.");
    }

    return this.enqueueSessionNavigation(async () => {
      const previousSession = this.currentSession;
      const forkedSessionId = generateTimestampId();
      const forkedMessages = cloneHistoryThroughAssistantMessage(
        sourceSession.messages,
        assistantMessageId,
        () => this.generateId(),
        {
          sourceSessionId: sourceSession.id,
          targetSessionId: forkedSessionId,
        },
      );
      const lastActiveItemKey = resolveForkItemKey(
        sourceSession.messages,
        assistantMessageId,
        sourceSession.lastActiveItemKey,
      );
      const forkArtifactIds = collectForkArtifactIds(forkedMessages);
      let forkedSession: ChatSession | null = null;
      try {
        await getSessionArtifactStore().copyArtifactsForFork(
          sourceSession.id,
          forkedSessionId,
          forkArtifactIds,
        );
        forkedSession = await this.sessionStorage.createSession({
          sessionId: forkedSessionId,
          messages: forkedMessages,
          lastActiveItemKey,
          lastActiveItemLibraryID: lastActiveItemKey
            ? sourceSession.lastActiveItemLibraryID
            : undefined,
          selectedTier: sourceSession.selectedTier,
          resolvedModelId: sourceSession.resolvedModelId,
          activate: false,
        });
        await this.sessionStorage.setActiveSession(forkedSession.id);
      } catch (error) {
        await Promise.allSettled([
          ...(forkedSession
            ? [this.sessionStorage.deleteSession(forkedSession.id)]
            : []),
          getSessionArtifactStore().deleteSessionArtifacts(forkedSessionId),
        ]);
        throw error;
      }

      this.memoryManager.onBeforeSessionSwitch(
        previousSession,
        forkedSession.id,
      );
      this.maybeGenerateSessionTitle(previousSession, forkedSession.id);
      this.currentSession = forkedSession;
      try {
        await this.sessionStorage.cleanupAbandonedDraftSessions();
      } catch (error) {
        ztoolkit.log(
          "[ChatManager] Failed to clean abandoned drafts after forking:",
          getErrorMessage(error),
        );
      }
      this.applySessionItemContext(forkedSession);
      this.reconcileApprovalState(forkedSession);
      this.reconcileUserInputRequestState(forkedSession);
      this.notifySessionListUpdated();

      return forkedSession;
    });
  }

  /**
   * 切换到指定 session
   */
  async switchSession(sessionId: string): Promise<ChatSession | null> {
    await this.init();
    return this.enqueueSessionNavigation(() =>
      this.switchSessionLocked(sessionId),
    );
  }

  async getSessionById(sessionId: string): Promise<ChatSession | null> {
    await this.init();
    if (this.currentSession?.id === sessionId) {
      return this.currentSession;
    }
    const streamingSession = this.streamingSessions.get(sessionId);
    if (streamingSession) {
      return streamingSession;
    }
    return this.sessionStorage.loadSession(sessionId);
  }

  subscribeToConversationDeletion(
    listener: ConversationDeletionListener,
  ): () => void {
    this.conversationDeletionListeners.add(listener);
    return () => this.conversationDeletionListeners.delete(listener);
  }

  private notifyConversationDeletion(
    sessionId: string,
    messages?: ChatMessage[],
  ): void {
    if (!this.conversationDeletionListeners.size || messages?.length === 0)
      return;
    const ids = messages && new Set(messages.map(({ id }) => id));
    for (const listener of this.conversationDeletionListeners) {
      try {
        listener(sessionId, ids);
      } catch (error) {
        ztoolkit.log(
          "[ChatManager] Conversation deletion listener failed:",
          error,
        );
      }
    }
  }

  private async switchSessionLocked(
    sessionId: string,
  ): Promise<ChatSession | null> {
    const previousSession = this.currentSession;
    // Trigger memory extraction for the session we're leaving
    this.memoryManager.onBeforeSessionSwitch(previousSession, sessionId);
    this.maybeGenerateSessionTitle(previousSession, sessionId);

    try {
      // If the target session is currently streaming, reuse its in-memory
      // object so that isSessionActive(sendingSession) returns true and
      // live streaming updates resume on the UI.
      const session =
        this.streamingSessions.get(sessionId) ??
        (await this.sessionStorage.loadSession(sessionId));

      if (session) {
        this.currentSession = session;
        await this.sessionStorage.setActiveSession(sessionId);
        this.applySessionItemContext(session);
        this.reconcileApprovalState(session);
        this.reconcileUserInputRequestState(session);
      }
      return session;
    } catch (error) {
      if (error instanceof SessionLoadError) {
        ztoolkit.log("[ChatManager] switchSession failed:", error.message);
        this.onError?.(error);
        return null;
      }
      throw error;
    }
  }

  /**
   * 删除 session
   */
  async deleteSession(sessionId: string): Promise<void> {
    await this.init();
    return this.enqueueSessionNavigation(() =>
      this.deleteSessionLocked(sessionId),
    );
  }

  private async deleteSessionLocked(sessionId: string): Promise<void> {
    const deletingCurrentSession = this.currentSession?.id === sessionId;

    // Durable delete first. If the storage delete throws, pending approvals
    // and session policies remain intact so the user can retry or recover —
    // denying them before the delete would leave approvals killed while the
    // session still exists on disk.
    await this.sessionStorage.deleteSession(sessionId);

    getToolPermissionManager().denyPendingApprovals({
      sessionId,
      reason:
        "Pending tool approvals were denied because the session was deleted.",
    });
    this.agentRuntime.cancelPendingUserInputRequests(sessionId);
    getToolPermissionManager().clearSessionPolicies(sessionId);
    getSessionArtifactStore()
      .deleteSessionArtifacts(sessionId)
      .catch((error) => {
        ztoolkit.log(
          "[ChatManager] Failed to delete session artifacts:",
          getErrorMessage(error),
        );
      });

    this.invalidateSessionRun(sessionId, { abort: true });
    if (deletingCurrentSession) {
      this.currentSession = null;
    }
    this.notifyConversationDeletion(sessionId);

    // 清理 ContextManager 中的相关状态
    getContextManager().onSessionDeleted(sessionId);
    void getAntigravityService()
      .clearSession(sessionId)
      .catch(() => undefined);
    void getCodexService()
      .clearSession(sessionId)
      .catch(() => undefined);

    // 如果删除的是当前 session，切换到最近的或创建新的
    if (deletingCurrentSession) {
      try {
        this.currentSession =
          await this.sessionStorage.getOrCreateActiveSession();
      } catch (error) {
        if (error instanceof MissingActiveSessionError) {
          ztoolkit.log(
            "[ChatManager] Replacement active session is missing after delete, creating a fresh session:",
            error.message,
          );
          await this.sessionStorage.setActiveSession(null);
          this.currentSession = await this.sessionStorage.createSession();
        } else if (error instanceof SessionLoadError) {
          ztoolkit.log(
            "[ChatManager] Replacement active session failed to load after delete, creating a fresh session:",
            error.message,
          );
          this.onError?.(
            new Error(
              `Failed to load the replacement chat session: ${error.message}`,
            ),
          );
          await this.sessionStorage.setActiveSession(null);
          this.currentSession = await this.sessionStorage.createSession();
        } else {
          throw error;
        }
      }
      this.reconcileApprovalState(this.currentSession);
      this.reconcileUserInputRequestState(this.currentSession);
    }

    this.applySessionItemContext(this.currentSession);
  }

  /**
   * 获取所有 session 列表
   */
  async getAllSessions(): Promise<SessionMeta[]> {
    await this.init();
    return this.sessionStorage.listSessions();
  }

  startSearchHistoryBackfill(): void {
    this.sessionStorage.startSearchBackfill();
  }

  async stopSearchHistoryBackfill(): Promise<void> {
    await this.sessionStorage.stopSearchBackfill();
  }

  async searchHistoryGroups(
    input: SearchHistoryGroupsRequest,
  ): Promise<ChatHistorySearchPage> {
    await this.init();
    return this.sessionStorage.searchHistoryGroups(input);
  }

  async searchHistorySessionMatches(
    input: SearchHistorySessionMatchesRequest,
  ): Promise<ChatHistoryMessagePage> {
    await this.init();
    return this.sessionStorage.searchHistorySessionMatches(input);
  }

  async updateSessionTitle(
    sessionId: string,
    title: string | null,
    source: "generated" | "user" = "user",
  ): Promise<void> {
    await this.init();
    const normalizedTitle = title?.trim() || null;
    await this.sessionStorage.updateSessionTitle(
      sessionId,
      normalizedTitle,
      source,
    );

    const session = this.getTrackedSessionById(sessionId);
    if (session) {
      session.title = normalizedTitle || undefined;
      session.titleSource =
        normalizedTitle || source === "user" ? source : undefined;
      const now = Date.now();
      session.titleGeneratedAt =
        normalizedTitle && source === "generated" ? now : undefined;
      session.titleEditedAt = source === "user" ? now : undefined;
    }
  }

  private maybeGenerateSessionTitle(
    session: ChatSession | null,
    nextSessionId?: string,
  ): void {
    if (!session || session.id === nextSessionId) {
      return;
    }
    if (!this.sessionTitleService.isEligible(session)) {
      return;
    }

    void this.sessionTitleService
      .generateTitle(session)
      .then(async (title) => {
        if (!title) {
          return;
        }
        const latestSession =
          this.getTrackedSessionById(session.id) ??
          (await this.sessionStorage.loadSession(session.id));
        if (!latestSession || latestSession.titleSource === "user") {
          return;
        }
        if (latestSession.title?.trim()) {
          return;
        }
        await this.updateSessionTitle(session.id, title, "generated");
        this.notifySessionListUpdated();
      })
      .catch((error) => {
        ztoolkit.log(
          "[ChatManager] Failed to persist generated session title:",
          getErrorMessage(error),
        );
      });
  }

  /**
   * 显示错误消息到聊天界面
   */
  async showErrorMessage(content: string): Promise<void> {
    if (!this.currentSession) {
      await this.init();
    }

    const errorMessage: ChatMessage = {
      id: this.generateId(),
      role: "error",
      content,
      timestamp: Date.now(),
    };
    this.currentSession!.messages.push(errorMessage);
    await this.sessionStorage.insertMessage(
      this.currentSession!.id,
      errorMessage,
    );
    this.onMessageUpdate?.(this.currentSession!.messages);
  }

  async retryFailedTurn(
    sessionId: string,
    errorMessageId: string,
  ): Promise<boolean> {
    await this.init();
    const session = this.currentSession;
    if (session?.id !== sessionId || this.activeSessionRunIds.has(sessionId)) {
      return false;
    }

    const errorIndex = session.messages.findIndex(
      (message) => message.id === errorMessageId && message.role === "error",
    );
    if (errorIndex < 0) return false;

    let userMessage: ChatMessage | undefined;
    let assistantMessage: ChatMessage | undefined;
    for (let index = errorIndex - 1; index >= 0; index--) {
      const message = session.messages[index];
      if (
        !assistantMessage &&
        message.role === "assistant" &&
        message.streamingState === "interrupted"
      ) {
        assistantMessage = message;
      }
      if (message.role === "user") {
        userMessage = message;
        break;
      }
    }
    if (!userMessage) return false;

    const accepted = await this.sendMessage(userMessage.content, {
      item: this.getSessionItem(session),
      images: userMessage.images,
      resumeFailedTurn: true,
      reuseUserMessageId: userMessage.id,
      reuseAssistantMessageId: assistantMessage?.id,
      targetSession: session,
      requireTargetSessionActive: true,
    });
    if (!accepted) return false;

    const errorMessage = session.messages.find(
      (message) => message.id === errorMessageId && message.role === "error",
    );
    if (errorMessage) {
      await this.sessionStorage.deleteMessage(session.id, errorMessage.id);
      session.messages.splice(session.messages.indexOf(errorMessage), 1);
      if (this.isSessionActive(session)) {
        this.onMessageUpdate?.(session.messages);
      }
    }
    return true;
  }

  private createFailedAssistantSnapshot(
    assistantMessage: ChatMessage,
  ): FailedAssistantSnapshot | null {
    return this.failureTurnHandler.createFailedAssistantSnapshot(
      assistantMessage,
    );
  }

  private resetAssistantForRetry(assistantMessage: ChatMessage): void {
    this.failureTurnHandler.resetAssistantForRetry(assistantMessage);
  }

  private async finalizeFailedAssistantMessage(
    session: ChatSession,
    assistantMessage: ChatMessage,
    fallbackSnapshot: FailedAssistantSnapshot | null,
  ): Promise<boolean> {
    return this.failureTurnHandler.finalizeFailedAssistantMessage(
      session,
      assistantMessage,
      fallbackSnapshot,
    );
  }

  /**
   * 插入 item 切换的 system-notice 消息
   */
  private async insertItemSwitchNotice(
    newItemKey: string,
    newItemTitle: string,
    newItemLibraryID: number | undefined,
    session?: ChatSession,
  ): Promise<void> {
    const target = session ?? this.currentSession;
    if (!target) return;

    const notice: ChatMessage = {
      id: this.generateId(),
      role: "system",
      content: `--- Switched to paper: "${newItemTitle}" ---`,
      timestamp: Date.now(),
      isSystemNotice: true,
    };

    target.messages.push(notice);
    await this.sessionStorage.insertMessage(target.id, notice);
    target.lastActiveItemKey = newItemKey;
    target.lastActiveItemLibraryID = Number.isSafeInteger(newItemLibraryID)
      ? newItemLibraryID
      : undefined;
  }

  /**
   * 发送消息
   * @param content 消息内容
   * @param options 选项
   */
  async sendMessage(
    content: string,
    options: InternalSendMessageOptions = {},
  ): Promise<boolean> {
    await this.init();

    if (
      options.presentationAuthorization &&
      !hasValidPresentationAuthorization(
        options.presentationAuthorization,
        options.item,
      )
    ) {
      return false;
    }

    const item = options.item;
    const hasCurrentItem = item !== null && item !== undefined && item.id !== 0;
    const itemKey = hasCurrentItem ? item!.key : null;
    const itemTitle = hasCurrentItem ? getItemTitleSmart(item!) : null;
    ztoolkit.log(
      "[ChatManager] sendMessage called, hasCurrentItem:",
      hasCurrentItem,
      "itemKey:",
      itemKey,
    );

    // 确保有 session
    if (!this.currentSession) {
      try {
        this.currentSession =
          await this.sessionStorage.getOrCreateActiveSession();
      } catch (error) {
        if (error instanceof MissingActiveSessionError) {
          ztoolkit.log(
            "[ChatManager] Active session is missing during send, creating a fresh session:",
            error.message,
          );
          await this.sessionStorage.setActiveSession(null);
          this.currentSession = await this.sessionStorage.createSession();
        } else if (error instanceof SessionLoadError) {
          ztoolkit.log(
            "[ChatManager] Active session failed to load during send, creating a fresh session:",
            error.message,
          );
          this.onError?.(
            new Error(
              `Failed to load the active chat session: ${error.message}`,
            ),
          );
          await this.sessionStorage.setActiveSession(null);
          this.currentSession = await this.sessionStorage.createSession();
        } else {
          throw error;
        }
      }
    }

    // Capture a stable reference to the session we're sending in.
    // This ensures DB writes and in-memory mutations target the correct
    // session even if the user switches sessions mid-stream.
    if (
      options.requireTargetSessionActive &&
      this.currentSession !== options.targetSession
    ) {
      return false;
    }
    const sendingSession = options.targetSession || this.currentSession;
    if (this.activeSessionRunIds.has(sendingSession.id)) {
      this.onError?.(new Error(getString("chat-turn-in-progress")));
      return false;
    }
    if (sendingSession.userInputRequestState?.pendingRequests.length) {
      this.onError?.(
        new Error("Please answer the pending user-input question first."),
      );
      return false;
    }
    const reusedUserMessage = options.reuseUserMessageId
      ? sendingSession.messages.find(
          (message) =>
            message.id === options.reuseUserMessageId &&
            message.role === "user",
        )
      : undefined;
    if (options.reuseUserMessageId && !reusedUserMessage) {
      return false;
    }
    const reusedAssistantMessage = options.reuseAssistantMessageId
      ? sendingSession.messages.find(
          (message) =>
            message.id === options.reuseAssistantMessageId &&
            message.role === "assistant" &&
            message.streamingState === "interrupted",
        )
      : undefined;
    if (options.reuseAssistantMessageId && !reusedAssistantMessage) {
      return false;
    }
    const reusedAssistantContext = reusedAssistantMessage
      ? createInterruptedAssistantContextMessage(reusedAssistantMessage)
      : null;
    const initialAssistantContent = reusedAssistantMessage?.content || "";
    const initialAssistantReasoning = reusedAssistantMessage?.reasoning;
    const { runId: sessionRunId, abortSignal } =
      this.beginSessionRun(sendingSession);
    const ensureSendingSessionTracked = () => {
      this.ensureTrackedRun(sendingSession, sessionRunId);
    };
    const chatStartedAt = Date.now();
    let chatProviderId = getProviderManager().getActiveProviderId();
    let chatCompletedTracked = false;
    const trackChatCompleted = (success: boolean) => {
      if (chatCompletedTracked) {
        return;
      }
      chatCompletedTracked = true;
      getAnalyticsService().track(ANALYTICS_EVENTS.chatCompleted, {
        provider: chatProviderId,
        success,
        duration_ms: Math.max(0, Date.now() - chatStartedAt),
      });
    };
    let presentationLaunchSession: PresentationToolLaunchSession | undefined;

    getAnalyticsService().track(ANALYTICS_EVENTS.chatSent, {
      provider: getProviderManager().getActiveProviderId(),
      has_item: hasCurrentItem,
      attach_pdf: !!options.attachPdf,
      image_count: options.images?.length || 0,
      file_count: options.files?.length || 0,
      has_selected_text: !!options.selectedText,
    });

    try {
      const itemLibraryID = hasCurrentItem
        ? Number.isSafeInteger(item!.libraryID)
          ? item!.libraryID
          : Zotero.Libraries.userLibraryID
        : null;
      const sessionItemLibraryID = sendingSession.lastActiveItemKey
        ? (sendingSession.lastActiveItemLibraryID ??
          Zotero.Libraries.userLibraryID)
        : null;
      const itemContextChanged =
        itemKey !== sendingSession.lastActiveItemKey ||
        (itemKey !== null && itemLibraryID !== sessionItemLibraryID);

      // 检查是否需要插入 item 切换通知。Zotero item key 只在单个
      // library 内唯一，因此同 key 跨个人库/群组库也必须视为切换。
      if (itemContextChanged) {
        if (hasCurrentItem) {
          // 切换到新 item
          await this.insertItemSwitchNotice(
            itemKey!,
            itemTitle!,
            itemLibraryID ?? undefined,
            sendingSession,
          );
        } else if (sendingSession.lastActiveItemKey !== null) {
          // 从有 item 切换到无 item
          const notice: ChatMessage = {
            id: this.generateId(),
            role: "system",
            content: `--- No paper selected ---`,
            timestamp: Date.now(),
            isSystemNotice: true,
          };
          sendingSession.messages.push(notice);
          await this.sessionStorage.insertMessage(sendingSession.id, notice);
          sendingSession.lastActiveItemKey = null;
          sendingSession.lastActiveItemLibraryID = undefined;
        }
      }

      // The reader can move independently from a background chat session.
      // Keep the foreground compatibility pointer aligned with the visible
      // session; the tool runtime below binds this send through
      // sendingSession.lastActiveItemKey instead.
      if (this.isSessionActive(sendingSession)) {
        this.currentItemKey = itemKey;
        this.currentItemLibraryID = itemLibraryID;
        getPdfToolManager().setCurrentItemKey(itemKey);
      }

      const externalEngine = getAntigravityService().isAntigravityModeEnabled()
        ? "antigravity"
        : getCodexService().isCodexModeEnabled()
          ? "codex"
          : null;
      if (externalEngine) {
        chatProviderId = externalEngine;
        const ok = await this.sendMessageViaAntigravity({
          engine: externalEngine,
          content,
          options,
          sendingSession,
          item,
          itemKey,
          hasCurrentItem,
          reusedUserMessage,
          reusedAssistantMessage,
          abortSignal,
          sessionRunId,
          trackChatCompleted,
        });
        return ok;
      }

      // 获取活动的 AI 提供商
      const providerManager = getProviderManager();
      const provider = this.getActiveProvider();
      chatProviderId = providerManager.getActiveProviderId();
      ztoolkit.log(
        "[ChatManager] provider:",
        provider?.getName(),
        "isReady:",
        provider?.isReady(),
      );

      if (!provider || !provider.isReady()) {
        ztoolkit.log("[ChatManager] Provider not ready, showing error in chat");
        const errorMessage: ChatMessage = {
          id: this.generateId(),
          role: "assistant",
          content: getString(
            "chat-error-no-provider" as Parameters<typeof getString>[0],
          ),
          timestamp: Date.now(),
        };
        sendingSession.messages.push(errorMessage);
        await this.sessionStorage.insertMessage(
          sendingSession.id,
          errorMessage,
        );
        if (this.isSessionActive(sendingSession)) {
          this.onMessageUpdate?.(sendingSession.messages);
        }
        trackChatCompleted(false);
        return false;
      }

      let legacyPdfText: string | undefined;

      // PDF 附件相关
      let pdfAttachment:
        | { data: string; mimeType: string; name: string }
        | undefined;
      let pdfWasAttached = false;
      let pdfExtractionFailed = false;

      ztoolkit.log(
        "[Tool Calling] provider type:",
        provider?.constructor?.name,
      );
      ztoolkit.log(
        "[Tool Calling] providerSupportsToolCalling:",
        providerSupportsToolCalling(provider),
      );

      // 如果 provider 支持 tool calling，启用 tool calling 模式
      // 即使没有 PDF，也可以使用 library 工具（搜索、笔记等）
      const useToolCalling = providerSupportsToolCalling(provider);
      if (options.allowedToolNames?.length && !useToolCalling) {
        throw new Error(getString("chat-note-summary-tools-unavailable"));
      }

      if (useToolCalling) {
        // 如果有当前 item，尝试提取 PDF（用于 PDF 相关工具）
        if (hasCurrentItem && item && !options.noteSummaryContext) {
          const hasPdf = await this.pdfExtractor.hasPdfAttachment(item);
          ztoolkit.log("[PDF Auto-detect] Item has PDF:", hasPdf);

          if (hasPdf) {
            const pdfText = await this.pdfExtractor.extractPdfText(item);
            if (pdfText) {
              pdfWasAttached = true;
              ztoolkit.log("[PDF Auto-detect] PDF extracted for tool calling");
            } else {
              pdfExtractionFailed = true;
              ztoolkit.log("[PDF Auto-detect] PDF text extraction failed");
              // 尝试原始 PDF 上传
              if (
                provider.supportsPdfUpload() &&
                getPref("uploadRawPdfOnFailure")
              ) {
                const pdfBase64 = await this.pdfExtractor.getPdfBase64(item);
                if (pdfBase64) {
                  pdfAttachment = pdfBase64;
                  pdfWasAttached = true;
                  ztoolkit.log(
                    "[PDF Auto-detect] Using raw PDF upload as fallback",
                  );
                }
              }
            }
          }
        }
      } else if (hasCurrentItem && item) {
        // Provider 不支持 tool calling，使用传统模式
        const hasPdf = await this.pdfExtractor.hasPdfAttachment(item);
        if (hasPdf) {
          const pdfText = await this.pdfExtractor.extractPdfText(item);
          if (pdfText) {
            pdfWasAttached = true;
            legacyPdfText = pdfText.substring(0, 50000);
            ztoolkit.log("[PDF Legacy] Embedded PDF content in message");
          }
        }
      }

      const finalContent = buildUserMessageContent(content, {
        selectedText: options.selectedText,
        selectedFromPdf: hasCurrentItem,
        pdfText: legacyPdfText,
        files: options.files,
      });

      // 创建用户消息
      const wasDraftSession = !reusedUserMessage
        ? this.isDraftSession(sendingSession)
        : false;
      const quotedMessages = normalizeQuotedMessageRefs(options.quotedMessages);
      const userMessage: ChatMessage = reusedUserMessage || {
        id: this.generateId(),
        role: "user",
        content: finalContent,
        images: options.images,
        files: options.files,
        quotedMessages: quotedMessages.length > 0 ? quotedMessages : undefined,
        timestamp: Date.now(),
        pdfContext: pdfWasAttached,
        selectedText: options.selectedText,
      };

      if (reusedUserMessage && options.editExistingUserMessage) {
        reusedUserMessage.content = finalContent;
        reusedUserMessage.images = options.images;
        reusedUserMessage.files = options.files;
        reusedUserMessage.quotedMessages =
          quotedMessages.length > 0 ? quotedMessages : undefined;
        reusedUserMessage.selectedText = options.selectedText;
        reusedUserMessage.pdfContext = pdfWasAttached;
        reusedUserMessage.editedAt = Date.now();
        await this.sessionStorage.updateUserMessage(
          sendingSession.id,
          reusedUserMessage,
        );
      } else if (!reusedUserMessage) {
        sendingSession.messages.push(userMessage);
        await this.sessionStorage.insertMessage(sendingSession.id, userMessage);
      }
      clearRetryableFailureState(sendingSession);
      const reusedUserIndex = reusedUserMessage
        ? sendingSession.messages.findIndex(
            (message) => message.id === reusedUserMessage.id,
          )
        : -1;
      const requestContextSession =
        reusedUserMessage && !options.resumeFailedTurn
          ? {
              ...sendingSession,
              messages: sendingSession.messages.slice(0, reusedUserIndex + 1),
              contextState: sendingSession.contextState
                ? { ...sendingSession.contextState }
                : undefined,
            }
          : sendingSession;
      // Reply-summary actions send the selected reply as an isolated, ephemeral
      // user payload. The visible summary command remains in chat history, but
      // the original conversation is not duplicated in the model request.
      const apiRequestContextSession =
        options.modelRequestContent === undefined
          ? requestContextSession
          : {
              ...requestContextSession,
              messages: [
                {
                  ...userMessage,
                  content: options.modelRequestContent,
                },
              ],
              contextSummary: undefined,
              contextState: undefined,
            };
      sendingSession.updatedAt = Date.now();
      if (wasDraftSession) {
        this.notifySessionListUpdated();
      }
      if (this.isSessionActive(sendingSession)) {
        this.onMessageUpdate?.(sendingSession.messages);
      }

      if (pdfExtractionFailed && !pdfAttachment) {
        await this.insertSystemNotice(
          sendingSession,
          "当前 PDF 未能提取出文字，且原始 PDF 回退不可用。可先对扫描件执行 OCR，或粘贴需要分析的段落。当前请求尚未读取到论文正文。",
          { notify: false },
        );
      }
      if (pdfAttachment) {
        await this.insertSystemNotice(
          sendingSession,
          "PDF 文字提取失败，将随本次请求附上原始 PDF 供模型读取。",
          { notify: false },
        );
      }

      const preRequestLoadingMessage: ChatMessage = {
        id: this.generateId(),
        role: "assistant",
        content: "",
        streamingState: "in_progress",
        timestamp: Date.now(),
      };
      sendingSession.messages.push(preRequestLoadingMessage);
      if (this.isSessionActive(sendingSession)) {
        this.onMessageUpdate?.(sendingSession.messages);
      }

      const contextManager = getContextManager();
      let contextCompacted = false;
      try {
        contextCompacted = await contextManager.compactBeforeSendIfNeeded(
          apiRequestContextSession,
          async () => {
            if (options.modelRequestContent !== undefined) {
              return;
            }
            if (requestContextSession !== sendingSession) {
              sendingSession.contextSummary =
                requestContextSession.contextSummary;
              sendingSession.contextState = requestContextSession.contextState;
            }
            await this.sessionStorage.updateSessionMeta(sendingSession);
          },
          {
            provider,
            abortSignal,
            additionalTokens: estimateRequestTokens(
              [],
              [],
              provider.config.systemPrompt,
            ),
          },
        );
      } finally {
        const loadingIndex = sendingSession.messages.findIndex(
          (message) => message.id === preRequestLoadingMessage.id,
        );
        if (loadingIndex >= 0) {
          sendingSession.messages.splice(loadingIndex, 1);
        }
      }
      if (contextCompacted) {
        await this.insertSystemNotice(
          sendingSession,
          "上下文已自动压缩，较早的聊天内容已合并为摘要。",
          { notify: false },
        );
      }

      // 创建 AI 消息占位
      const assistantTurnStart = Date.now();
      const assistantMessage: ChatMessage = reusedAssistantMessage || {
        id: this.generateId(),
        role: "assistant",
        content: "",
        streamingState: "in_progress",
        timestamp: assistantTurnStart,
        turnStartedAt: assistantTurnStart,
        sourceItemKeys: (() => {
          const keys = normalizeSourceItemKeys(
            options.trustedSourceItemKeys === undefined
              ? itemKey && (useToolCalling || pdfWasAttached)
                ? [itemKey]
                : []
              : options.trustedSourceItemKeys,
          );
          return keys.length > 0 ? keys : undefined;
        })(),
      };

      if (reusedAssistantMessage) {
        assistantMessage.streamingState = "in_progress";
        assistantMessage.timestamp = assistantTurnStart;
        assistantMessage.turnStartedAt = assistantTurnStart;
        this.resetAssistantForRetry(assistantMessage);
        assistantMessage.content = initialAssistantContent;
        assistantMessage.reasoning = initialAssistantReasoning;
        await this.sessionStorage.updateMessageContent(
          sendingSession.id,
          assistantMessage.id,
          assistantMessage.content,
          assistantMessage.reasoning,
          {
            streamingState: "in_progress",
            presentationArtifacts: [],
            turnStartedAt: assistantMessage.turnStartedAt,
          },
        );
      } else {
        sendingSession.messages.push(assistantMessage);
        await this.sessionStorage.insertMessage(
          sendingSession.id,
          assistantMessage,
        );
      }
      if (options.onAssistantMessageCreated) {
        try {
          options.onAssistantMessageCreated({
            sessionId: sendingSession.id,
            assistantMessageId: assistantMessage.id,
          });
        } catch (error) {
          ztoolkit.log(
            "[ChatManager] Assistant-message callback failed:",
            error,
          );
        }
      }
      sendingSession.executionPlan = undefined;
      if (!options.resumeFailedTurn) {
        sendingSession.toolExecutionState = undefined;
      }
      sendingSession.toolApprovalState = undefined;
      await this.sessionStorage.updateSessionMeta(sendingSession);
      if (this.isSessionActive(sendingSession)) {
        this.onExecutionPlanUpdate?.(sendingSession.executionPlan);
      }
      if (this.isSessionActive(sendingSession)) {
        this.onMessageUpdate?.(sendingSession.messages);
      }
      if (!this.isSessionTracked(sendingSession, sessionRunId)) {
        return true;
      }

      const { messages: filteredMessages, summaryTriggered } =
        contextManager.filterMessages(apiRequestContextSession);

      // 从过滤后的消息中排除最后一条 (assistant 占位)
      const messagesWithoutPlaceholder = filteredMessages.filter(
        (message: ChatMessage) => message.id !== assistantMessage.id,
      );
      if (reusedAssistantContext) {
        messagesWithoutPlaceholder.push(reusedAssistantContext);
      }
      const messagesForApi = applyQuotedMessagesToModelRequest(
        messagesWithoutPlaceholder,
      );

      ztoolkit.log(
        "[API Request] Original message count:",
        sendingSession.messages.length,
      );
      ztoolkit.log(
        "[API Request] Filtered message count:",
        messagesForApi.length,
      );
      ztoolkit.log("[API Request] Use tool calling:", useToolCalling);

      // 如果启用 tool calling
      if (useToolCalling && providerSupportsToolCalling(provider)) {
        ztoolkit.log("[Tool Calling] Using tool calling mode");
        const toolCallingResult = await this.sendMessageWithToolCalling(
          provider,
          messagesForApi,
          assistantMessage,
          pdfWasAttached,
          summaryTriggered,
          hasCurrentItem,
          item!,
          sendingSession,
          sessionRunId,
          (providerId) => {
            chatProviderId = providerId;
          },
          options.resumeFailedTurn === true,
          abortSignal,
          options.allowedToolNames,
          options.noteSummaryContext,
          options.lockedToolItemKey,
          options.presentationAuthorization,
          presentationLaunchSession,
          pdfAttachment,
          apiRequestContextSession,
          options.modelRequestContent === undefined,
        );
        if (toolCallingResult !== null) {
          trackChatCompleted(toolCallingResult);
        }
        return true;
      }

      let latestFailedAssistantSnapshot: FailedAssistantSnapshot | null = null;

      const captureFailedAssistantSnapshot = () => {
        latestFailedAssistantSnapshot = selectMoreSubstantialSnapshot(
          this.createFailedAssistantSnapshot(assistantMessage),
          latestFailedAssistantSnapshot,
        );
      };
      const resetAssistantForAttempt = () => {
        this.resetAssistantForRetry(assistantMessage);
        if (reusedAssistantMessage) {
          assistantMessage.content = initialAssistantContent;
          assistantMessage.reasoning = initialAssistantReasoning;
        }
      };

      // 传统模式：流式调用（可恢复错误使用同一 Provider/模型重试）
      try {
        await providerManager.executeWithRetry(
          provider,
          async () => {
            const currentProvider = provider;
            chatProviderId = currentProvider.config.id;

            ensureSendingSessionTracked();

            // 重试时清空当前显示，但保留最后一份非空输出供终态失败恢复。
            captureFailedAssistantSnapshot();
            resetAssistantForAttempt();

            let checkpointTimer: ReturnType<typeof setTimeout> | null = null;
            let checkpointQueue: Promise<void> = Promise.resolve();

            const enqueueCheckpoint = (
              streamingState: ChatMessageStreamingState | null,
            ): Promise<void> => {
              if (!this.isSessionTracked(sendingSession, sessionRunId)) {
                return checkpointQueue;
              }
              checkpointQueue = checkpointQueue
                .catch(() => undefined)
                .then(async () => {
                  if (!this.isSessionTracked(sendingSession, sessionRunId)) {
                    return;
                  }
                  const sanitizedCheckpoint = sanitizeEvidenceReferences(
                    assistantMessage.content,
                    [],
                  );
                  await this.sessionStorage.updateMessageContent(
                    sendingSession.id,
                    assistantMessage.id,
                    sanitizedCheckpoint.content,
                    assistantMessage.reasoning,
                    {
                      streamingState,
                      evidence: [],
                      sourceItemKeys: assistantMessage.sourceItemKeys || [],
                    },
                  );
                });
              return checkpointQueue;
            };

            const scheduleCheckpoint = (): void => {
              if (!this.isSessionTracked(sendingSession, sessionRunId)) {
                return;
              }
              if (checkpointTimer) {
                return;
              }
              checkpointTimer = setTimeout(() => {
                checkpointTimer = null;
                if (!this.isSessionTracked(sendingSession, sessionRunId)) {
                  return;
                }
                void enqueueCheckpoint("in_progress");
              }, 1000);
            };

            const flushCheckpoint = async (
              streamingState: ChatMessageStreamingState | null,
            ): Promise<void> => {
              if (checkpointTimer) {
                clearTimeout(checkpointTimer);
                checkpointTimer = null;
              }
              if (!this.isSessionTracked(sendingSession, sessionRunId)) {
                return;
              }
              await enqueueCheckpoint(streamingState);
            };

            const streamCurrentProvider = () =>
              new Promise<void>((resolve, reject) => {
                const callbacks: StreamCallbacks = {
                  onChunk: (chunk: string) => {
                    if (!this.isSessionTracked(sendingSession, sessionRunId)) {
                      return;
                    }
                    assistantMessage.content += chunk;
                    scheduleCheckpoint();
                    if (this.isSessionActive(sendingSession)) {
                      this.onStreamingUpdate?.(
                        assistantMessage.content,
                        assistantMessage.id,
                      );
                    }
                  },
                  onReasoningChunk: (chunk: string) => {
                    if (!this.isSessionTracked(sendingSession, sessionRunId)) {
                      return;
                    }
                    assistantMessage.reasoning =
                      (assistantMessage.reasoning || "") + chunk;
                    scheduleCheckpoint();
                    if (this.isSessionActive(sendingSession)) {
                      this.onReasoningUpdate?.(
                        assistantMessage.reasoning,
                        assistantMessage.id,
                        assistantMessage.reasoningTokens,
                      );
                    }
                  },
                  onUsageUpdate: (delta) => {
                    if (!this.isSessionTracked(sendingSession, sessionRunId)) {
                      return;
                    }
                    applyTurnTokenUsage(assistantMessage, delta);
                    void recordTokenUsage(
                      delta,
                      currentProvider.config.defaultModel ||
                        currentProvider.config.name,
                    ).catch((error: unknown) => {
                      ztoolkit.log(
                        "[TokenStats] Failed to record usage:",
                        error,
                      );
                    });
                    scheduleCheckpoint();
                    if (this.isSessionActive(sendingSession)) {
                      this.onReasoningUpdate?.(
                        assistantMessage.reasoning ?? "",
                        assistantMessage.id,
                        assistantMessage.reasoningTokens,
                      );
                    }
                  },
                  onComplete: async (fullContent: string) => {
                    if (!this.isSessionTracked(sendingSession, sessionRunId)) {
                      if (checkpointTimer) {
                        clearTimeout(checkpointTimer);
                        checkpointTimer = null;
                      }
                      resolve();
                      return;
                    }
                    assistantMessage.content = sanitizeEvidenceReferences(
                      sanitizeSourceGroupTargets(
                        initialAssistantContent + fullContent,
                        collectTrustedSourceTargets([]),
                      ),
                      [],
                    ).content;
                    assistantMessage.evidence = undefined;
                    assistantMessage.streamingState = undefined;
                    assistantMessage.timestamp = Date.now();
                    sendingSession.updatedAt = Date.now();
                    clearRetryableFailureState(sendingSession);

                    // Clean up empty reasoning
                    if (!assistantMessage.reasoning) {
                      delete assistantMessage.reasoning;
                    }

                    await flushCheckpoint(null);
                    await this.sessionStorage.updateSessionMeta(sendingSession);
                    if (this.isSessionActive(sendingSession)) {
                      this.onMessageUpdate?.(sendingSession.messages);

                      if (pdfWasAttached) {
                        this.onPdfAttached?.();
                      }
                      this.onMessageComplete?.();
                    }

                    // 异步触发摘要生成（不阻塞主流程）
                    if (summaryTriggered) {
                      contextManager
                        .generateSummaryAsync(sendingSession, async () => {
                          ensureSendingSessionTracked();
                          await this.sessionStorage.updateSessionMeta(
                            sendingSession,
                          );
                        })
                        .catch((err: unknown) => {
                          ztoolkit.log(
                            "[ChatManager] Summary generation failed:",
                            err,
                          );
                        });
                    }

                    resolve();
                  },
                  onError: async (error: Error) => {
                    ztoolkit.log("[API Error]", error.message);
                    if (checkpointTimer) {
                      clearTimeout(checkpointTimer);
                      checkpointTimer = null;
                    }
                    if (!this.isSessionTracked(sendingSession, sessionRunId)) {
                      resolve();
                      return;
                    }

                    // Reject so the same-provider retry policy can decide whether to replay.
                    reject(error);
                  },
                };

                assertRequestFitsContext(
                  messagesForApi,
                  sendingSession,
                  [],
                  currentProvider.config.systemPrompt,
                  currentProvider,
                );
                currentProvider.streamChatCompletion(
                  messagesForApi,
                  callbacks,
                  pdfAttachment,
                  abortSignal,
                );
              });

            try {
              return await streamCurrentProvider();
            } catch (error) {
              await checkpointQueue.catch(() => undefined);
              captureFailedAssistantSnapshot();
              throw error;
            }
          },
          this.createProviderRetryOptions(abortSignal),
        );

        trackChatCompleted(true);
        return true;
      } catch (error) {
        if (error instanceof SessionRunInvalidatedError) {
          return true;
        }
        if (
          isAbortError(error) &&
          (isAbortRequested(abortSignal) ||
            !this.isSessionTracked(sendingSession, sessionRunId))
        ) {
          return true;
        }
        ztoolkit.log(
          "[ChatManager] Provider request failed after retries:",
          error,
        );

        await this.finalizeFailedAssistantMessage(
          sendingSession,
          assistantMessage,
          latestFailedAssistantSnapshot,
        );

        const errorMessage: ChatMessage = {
          id: this.generateId(),
          role: "error",
          content: getErrorMessage(error),
          timestamp: Date.now(),
        };

        sendingSession.messages.push(errorMessage);
        await this.sessionStorage.insertMessage(
          sendingSession.id,
          errorMessage,
        );
        await this.sessionStorage.updateSessionMeta(sendingSession);

        if (this.isSessionActive(sendingSession)) {
          this.onError?.(
            error instanceof Error ? error : new Error(String(error)),
          );
          this.onMessageUpdate?.(sendingSession.messages);
        }

        // The user message has already been persisted into the session.
        // Return success here so the UI clears the input instead of restoring
        // a draft that now duplicates the visible chat history.
        trackChatCompleted(false);
        return true;
      }
    } catch (error) {
      trackChatCompleted(false);
      throw error;
    } finally {
      presentationLaunchSession?.finish();
      this.completeSessionRun(sendingSession, sessionRunId);
    }
  }

  private async sendMessageViaAntigravity(params: {
    engine: "antigravity" | "codex";
    content: string;
    options: InternalSendMessageOptions;
    sendingSession: ChatSession;
    item?: Zotero.Item | null;
    itemKey: string | null;
    hasCurrentItem: boolean;
    reusedUserMessage?: ChatMessage;
    reusedAssistantMessage?: ChatMessage;
    abortSignal?: AbortSignal;
    sessionRunId: number;
    trackChatCompleted: (success: boolean) => void;
  }): Promise<boolean> {
    const {
      engine,
      content,
      options,
      sendingSession,
      item,
      itemKey,
      hasCurrentItem,
      reusedUserMessage,
      reusedAssistantMessage,
      abortSignal,
      sessionRunId,
      trackChatCompleted,
    } = params;

    const antigravity =
      engine === "codex" ? getCodexService() : getAntigravityService();
    const brandName = engine === "codex" ? "Codex" : "Antigravity";
    const finalContent = buildUserMessageContent(content, {
      selectedText: options.selectedText,
      selectedFromPdf: hasCurrentItem,
      files: options.files,
    });

    const wasDraftSession = !reusedUserMessage
      ? this.isDraftSession(sendingSession)
      : false;
    const quotedMessages = normalizeQuotedMessageRefs(options.quotedMessages);
    const userMessage: ChatMessage = reusedUserMessage || {
      id: this.generateId(),
      role: "user",
      content: finalContent,
      images: options.images,
      files: options.files,
      quotedMessages: quotedMessages.length > 0 ? quotedMessages : undefined,
      timestamp: Date.now(),
      pdfContext: hasCurrentItem,
      selectedText: options.selectedText,
    };

    if (reusedUserMessage && options.editExistingUserMessage) {
      reusedUserMessage.content = finalContent;
      reusedUserMessage.images = options.images;
      reusedUserMessage.files = options.files;
      reusedUserMessage.quotedMessages =
        quotedMessages.length > 0 ? quotedMessages : undefined;
      reusedUserMessage.selectedText = options.selectedText;
      reusedUserMessage.editedAt = Date.now();
      await this.sessionStorage.updateUserMessage(
        sendingSession.id,
        reusedUserMessage,
      );
    } else if (!reusedUserMessage) {
      sendingSession.messages.push(userMessage);
      await this.sessionStorage.insertMessage(sendingSession.id, userMessage);
    }

    sendingSession.updatedAt = Date.now();
    if (wasDraftSession) {
      this.notifySessionListUpdated();
    }

    const assistantTurnStart = Date.now();
    const assistantMessage: ChatMessage = reusedAssistantMessage || {
      id: this.generateId(),
      role: "assistant",
      content: "",
      streamingState: "in_progress",
      timestamp: assistantTurnStart,
      turnStartedAt: assistantTurnStart,
      sourceItemKeys: itemKey ? [itemKey] : undefined,
    };

    if (reusedAssistantMessage) {
      assistantMessage.streamingState = "in_progress";
      assistantMessage.timestamp = assistantTurnStart;
      assistantMessage.turnStartedAt = assistantTurnStart;
      assistantMessage.content = "";
      assistantMessage.reasoning = undefined;
      await this.sessionStorage.updateMessageContent(
        sendingSession.id,
        assistantMessage.id,
        "",
        undefined,
        { streamingState: "in_progress", turnStartedAt: assistantTurnStart },
      );
    } else {
      sendingSession.messages.push(assistantMessage);
      await this.sessionStorage.insertMessage(
        sendingSession.id,
        assistantMessage,
      );
    }

    if (this.isSessionActive(sendingSession)) {
      this.onMessageUpdate?.(sendingSession.messages);
    }

    let hasNativeAcpPlan = false;
    const notifyExecutionPlan = (): void => {
      if (
        this.isSessionTracked(sendingSession, sessionRunId) &&
        this.isSessionActive(sendingSession)
      ) {
        this.onExecutionPlanUpdate?.(sendingSession.executionPlan);
      }
    };
    const finalizePlan = (
      outcome: "completed" | "failed" | "cancelled",
    ): void => {
      if (!sendingSession.executionPlan) return;
      sendingSession.executionPlan =
        outcome === "cancelled"
          ? undefined
          : finalizeAntigravityExecutionPlan(
              sendingSession.executionPlan,
              outcome,
            );
      if (this.isSessionActive(sendingSession)) {
        this.onExecutionPlanUpdate?.(sendingSession.executionPlan);
      }
    };

    sendingSession.executionPlan = createAntigravityExecutionPlan(
      content,
      userMessage.id,
      assistantTurnStart,
    );
    notifyExecutionPlan();

    const segments: AntigravityContentSegment[] = [];
    const toolIndexById = new Map<string, number>();
    const toolStatusLabels = {
      calling: getString("tool-status-calling"),
      completed: getString("tool-status-done"),
      error: getString("tool-status-error"),
    };

    const renderSegments = (): string =>
      renderAntigravityContentSegments(segments, toolStatusLabels);

    const flushStreaming = (): void => {
      assistantMessage.content = renderSegments();
      if (
        this.isSessionTracked(sendingSession, sessionRunId) &&
        this.isSessionActive(sendingSession)
      ) {
        this.onStreamingUpdate?.(assistantMessage.content, assistantMessage.id);
      }
    };

    let titleUpdatedByAcp = false;
    const permissionManager = getToolPermissionManager();
    const contextUsedBeforeTurn =
      antigravity.getSessionUsage(sendingSession.id)?.used ?? 0;
    let latestContextUsed: number | undefined;
    let tokenStatsRecorded = false;

    const recordAntigravityTurnStats = (
      promptUsage?: AntigravityUsageInfo | null,
    ): void => {
      if (tokenStatsRecorded) return;
      tokenStatsRecorded = true;
      const answerText = segments
        .filter(
          (seg): seg is { kind: "text"; text: string } => seg.kind === "text",
        )
        .map((seg) => seg.text)
        .join("");
      const resolved = resolveAntigravityTurnTokenUsage({
        promptUsage,
        contextUsedBeforeTurn,
        contextUsedAfterTurn:
          latestContextUsed ??
          antigravity.getSessionUsage(sendingSession.id)?.used,
        estimatedInputTokens: estimateTextTokens(finalContent),
        estimatedOutputTokens: estimateTextTokens(answerText),
        estimatedReasoningTokens: estimateTextTokens(
          assistantMessage.reasoning || "",
        ),
      });
      if (!resolved) return;
      assistantMessage.turnUsage = {
        ...(assistantMessage.turnUsage || {}),
        ...resolved,
      };
      if (typeof resolved.reasoningTokens === "number") {
        assistantMessage.reasoningTokens = resolved.reasoningTokens;
      }
      const statsModelName = formatAntigravityStatsModelName(
        antigravity.getSelectedModelId(),
        antigravity.getSnapshot().models,
        brandName,
      );
      void recordTokenUsage(resolved, statsModelName).catch(
        (recordError: unknown) => {
          ztoolkit.log(
            `[TokenStats] Failed to record ${brandName} usage:`,
            recordError,
          );
        },
      );
    };

    try {
      const userMessageIndex = sendingSession.messages.indexOf(userMessage);
      const priorSessionMessages =
        userMessageIndex >= 0
          ? sendingSession.messages.slice(0, userMessageIndex)
          : sendingSession.messages.filter(
              (m) => m.id !== userMessage.id && m.id !== assistantMessage.id,
            );
      const promptResult = await antigravity.runTurn(
        {
          sessionId: sendingSession.id,
          content: finalContent,
          item,
          images: options.images,
          selectedText: options.selectedText,
          quotedMessages: userMessage.quotedMessages,
          historyMessages: priorSessionMessages,
          abortSignal,
        },
        {
          onThinkingDelta: (delta) => {
            assistantMessage.reasoning =
              (assistantMessage.reasoning || "") + delta;
            if (
              this.isSessionTracked(sendingSession, sessionRunId) &&
              this.isSessionActive(sendingSession)
            ) {
              this.onReasoningUpdate?.(
                assistantMessage.reasoning,
                assistantMessage.id,
                assistantMessage.reasoningTokens,
              );
            }
          },
          onTextDelta: (delta) => {
            const last = segments[segments.length - 1];
            if (last && last.kind === "text") {
              last.text += delta;
            } else {
              segments.push({ kind: "text", text: delta });
            }
            flushStreaming();
          },
          onToolCall: (toolCall) => {
            let mergedInfo = toolCall;
            const existingIdx = toolIndexById.get(toolCall.toolCallId);
            if (existingIdx !== undefined) {
              const existing = segments[existingIdx];
              if (existing && existing.kind === "tool") {
                existing.info = mergeAntigravityToolCallUpdate(
                  existing.info,
                  toolCall,
                );
                mergedInfo = existing.info;
              }
            } else {
              toolIndexById.set(toolCall.toolCallId, segments.length);
              segments.push({
                kind: "tool",
                id: toolCall.toolCallId,
                info: toolCall,
              });
            }
            if (sendingSession.executionPlan) {
              sendingSession.executionPlan = applyAntigravityToolCallToPlan(
                sendingSession.executionPlan,
                mergedInfo,
                { hasNativePlan: hasNativeAcpPlan },
              );
              notifyExecutionPlan();
            }
            flushStreaming();
          },
          onToolCallUpdate: (toolCall) => {
            let mergedInfo = toolCall;
            const existingIdx = toolIndexById.get(toolCall.toolCallId);
            if (existingIdx !== undefined) {
              const existing = segments[existingIdx];
              if (existing && existing.kind === "tool") {
                existing.info = mergeAntigravityToolCallUpdate(
                  existing.info,
                  toolCall,
                );
                mergedInfo = existing.info;
              }
            } else if (toolCall.toolCallId) {
              toolIndexById.set(toolCall.toolCallId, segments.length);
              segments.push({
                kind: "tool",
                id: toolCall.toolCallId,
                info: toolCall,
              });
            }
            if (sendingSession.executionPlan) {
              sendingSession.executionPlan = applyAntigravityToolCallToPlan(
                sendingSession.executionPlan,
                mergedInfo,
                { hasNativePlan: hasNativeAcpPlan },
              );
              notifyExecutionPlan();
            }
            flushStreaming();
          },
          onPlanUpdate: (entries) => {
            if (entries.length === 0) return;
            hasNativeAcpPlan = true;
            const basePlan =
              sendingSession.executionPlan ||
              createAntigravityExecutionPlan(content, userMessage.id);
            sendingSession.executionPlan = applyAntigravityAcpPlan(
              basePlan,
              entries,
            );
            notifyExecutionPlan();
          },
          onUsage: (usage) => {
            if (typeof usage.used === "number" && usage.used >= 0) {
              latestContextUsed = usage.used;
            }
            const nextTurnUsage = {
              ...(assistantMessage.turnUsage || {}),
              ...(typeof usage.inputTokens === "number"
                ? { inputTokens: usage.inputTokens }
                : {}),
              ...(typeof usage.outputTokens === "number"
                ? { outputTokens: usage.outputTokens }
                : {}),
              ...(typeof usage.thoughtTokens === "number"
                ? { reasoningTokens: usage.thoughtTokens }
                : {}),
              ...(typeof usage.totalTokens === "number"
                ? { totalTokens: usage.totalTokens }
                : typeof usage.used === "number"
                  ? { totalTokens: usage.used }
                  : {}),
            };
            assistantMessage.turnUsage = nextTurnUsage;
            if (typeof usage.thoughtTokens === "number") {
              assistantMessage.reasoningTokens = usage.thoughtTokens;
            }
            if (
              this.isSessionTracked(sendingSession, sessionRunId) &&
              this.isSessionActive(sendingSession)
            ) {
              if (assistantMessage.reasoning) {
                this.onReasoningUpdate?.(
                  assistantMessage.reasoning,
                  assistantMessage.id,
                  assistantMessage.reasoningTokens,
                );
              } else {
                this.onStreamingUpdate?.(
                  assistantMessage.content,
                  assistantMessage.id,
                );
              }
            }
          },
          onTitleUpdate: (title) => {
            const trimmed = title.trim();
            if (!trimmed || sendingSession.titleSource === "user") return;
            titleUpdatedByAcp = true;
            sendingSession.title = trimmed;
            sendingSession.titleSource = "generated";
            sendingSession.titleGeneratedAt = Date.now();
            void this.sessionStorage
              .updateSessionMeta(sendingSession)
              .then(() => this.notifySessionListUpdated())
              .catch(() => undefined);
          },
          onPermissionRequest: permissionManager.hasApprovalChannel()
            ? async (permReq) => {
                if (shouldAutoAllowAntigravityPermission(permReq)) {
                  return pickAntigravityPermissionOption(
                    permReq,
                    "allow",
                    "once",
                  );
                }
                const target = classifyAntigravityApprovalTarget(permReq);
                const rawInput = permReq.toolCall?.rawInput;
                const argsObj =
                  rawInput &&
                  typeof rawInput === "object" &&
                  !Array.isArray(rawInput)
                    ? (rawInput as Record<string, unknown>)
                    : rawInput !== undefined
                      ? { input: rawInput }
                      : {};
                const argsJson = (() => {
                  try {
                    return JSON.stringify(argsObj);
                  } catch {
                    return "{}";
                  }
                })();
                const decision =
                  await permissionManager.requestExternalApproval(
                    {
                      toolCall: {
                        id: permReq.toolCall?.toolCallId || this.generateId(),
                        type: "function",
                        function: {
                          name: target.policyToolName,
                          arguments: argsJson,
                        },
                      },
                      args: argsObj,
                      sessionId: sendingSession.id,
                      assistantMessageId: assistantMessage.id,
                    },
                    {
                      name: target.policyToolName,
                      riskLevel: target.riskLevel,
                      mode: "ask",
                      description: target.description,
                    },
                    abortSignal,
                  );
                if (abortSignal?.aborted) {
                  return { outcome: "cancelled" };
                }
                return pickAntigravityPermissionOption(
                  permReq,
                  decision.verdict,
                  decision.scope,
                );
              }
            : undefined,
        },
      );

      assistantMessage.content = renderSegments();
      assistantMessage.streamingState = undefined;
      assistantMessage.timestamp = Date.now();
      sendingSession.updatedAt = Date.now();
      antigravity.markSessionHistorySynced(
        sendingSession.id,
        sendingSession.messages,
      );
      finalizePlan("completed");
      recordAntigravityTurnStats(promptResult.usage);

      await this.sessionStorage.updateMessageContent(
        sendingSession.id,
        assistantMessage.id,
        assistantMessage.content,
        assistantMessage.reasoning,
        { streamingState: null },
      );
      await this.sessionStorage.updateSessionMeta(sendingSession);
      if (!titleUpdatedByAcp) {
        this.maybeGenerateSessionTitle(sendingSession);
      }

      if (this.isSessionActive(sendingSession)) {
        this.onMessageUpdate?.(sendingSession.messages);
        this.onMessageComplete?.();
      }
      trackChatCompleted(true);
      return true;
    } catch (error) {
      if (isAbortError(error) || abortSignal?.aborted) {
        assistantMessage.content = renderSegments();
        assistantMessage.streamingState = "interrupted";
        finalizePlan("cancelled");
        recordAntigravityTurnStats(null);
        await this.sessionStorage.updateMessageContent(
          sendingSession.id,
          assistantMessage.id,
          assistantMessage.content,
          assistantMessage.reasoning,
          { streamingState: "interrupted" },
        );
        if (this.isSessionActive(sendingSession)) {
          this.onMessageUpdate?.(sendingSession.messages);
          this.onMessageComplete?.();
        }
        trackChatCompleted(false);
        return true;
      }

      ztoolkit.log("[ChatManager] Antigravity turn failed:", error);
      assistantMessage.content = renderSegments();
      assistantMessage.streamingState = "interrupted";
      finalizePlan("failed");
      await this.sessionStorage.updateMessageContent(
        sendingSession.id,
        assistantMessage.id,
        assistantMessage.content,
        assistantMessage.reasoning,
        { streamingState: "interrupted" },
      );

      const errorMessage: ChatMessage = {
        id: this.generateId(),
        role: "error",
        content: getErrorMessage(error),
        timestamp: Date.now(),
      };
      sendingSession.messages.push(errorMessage);
      await this.sessionStorage.insertMessage(sendingSession.id, errorMessage);
      await this.sessionStorage.updateSessionMeta(sendingSession);

      if (this.isSessionActive(sendingSession)) {
        this.onError?.(
          error instanceof Error ? error : new Error(String(error)),
        );
        this.onMessageUpdate?.(sendingSession.messages);
        this.onMessageComplete?.();
      }
      trackChatCompleted(false);
      return true;
    }
  }

  /**
   * 使用 Tool Calling 发送消息
   * 优先使用 provider 支持的流式模式，否则使用非流式模式。
   * 每次模型请求独立重试，已完成的工具结果保留在当前上下文中。
   */
  private async sendMessageWithToolCalling(
    _provider: ToolCallingProvider,
    messagesForApi: ChatMessage[],
    assistantMessage: ChatMessage,
    pdfWasAttached: boolean,
    summaryTriggered: boolean,
    hasCurrentItem: boolean,
    item: Zotero.Item,
    sendingSession: ChatSession,
    sessionRunId: number,
    onProviderUsed: (providerId: string) => void,
    preserveToolExecutionState: boolean,
    abortSignal?: AbortSignal,
    allowedToolNames?: readonly string[],
    noteSummaryContext?: NoteSummaryContext,
    lockedToolItemKey?: string,
    presentationAuthorization?: PresentationLaunchAuthorization,
    presentationLaunchSession?: PresentationToolLaunchSession,
    pdfAttachment?: PdfAttachment,
    requestContextSession: ChatSession = sendingSession,
    persistCompaction = true,
  ): Promise<boolean | null> {
    const pdfToolManager = getPdfToolManager();
    const providerManager = getProviderManager();
    const ensureSendingSessionTracked = () => {
      this.ensureTrackedRun(sendingSession, sessionRunId);
    };

    let searchScopeGateEnabled = false;
    let selectedSearchScope = preserveToolExecutionState
      ? findCompletedSearchScope(
          sendingSession.toolExecutionState?.results || [],
        )
      : undefined;
    const allowedToolNameSet = allowedToolNames
      ? new Set(allowedToolNames)
      : null;
    const buildToolsForCurrentSearchScope = (
      provider: AIProvider | null | undefined,
    ): ToolDefinition[] => {
      // An explicit allowlist is an exact request boundary. Do not inject the
      // search-scope gate or any other tool that the caller did not authorize.
      searchScopeGateEnabled =
        allowedToolNameSet === null &&
        provider?.supportsHostedWebSearch?.() === true;
      const scopedTools = this.getToolDefinitionsForProvider(
        provider,
        hasCurrentItem,
        selectedSearchScope,
        {
          includePresentation: false,
          includePresentationLauncher: false,
        },
      );
      const allowedTools = allowedToolNameSet
        ? scopedTools.filter((tool) =>
            allowedToolNameSet.has(tool.function.name),
          )
        : scopedTools;
      return searchScopeGateEnabled && !selectedSearchScope
        ? createPendingSearchScopeTools(allowedTools)
        : allowedTools;
    };
    const tools = buildToolsForCurrentSearchScope(_provider);
    const turnStartTools = tools.map((tool) => ({ ...tool }));
    const getStableSearchToolMode = (): SearchToolPromptMode =>
      searchScopeGateEnabled ? "gated" : getSearchToolPromptMode(tools);
    const includeFullChatContext = !noteSummaryContext;
    const hasPromptPaperContext = hasCurrentItem && includeFullChatContext;

    // 实时提取论文结构
    const paperStructure = hasPromptPaperContext
      ? await pdfToolManager.extractAndParsePaper(
          item.key,
          false,
          item.libraryID,
        )
      : undefined;
    ensureSendingSessionTracked();

    // Search for relevant memories using the last user message as query
    const lastUserMessage = messagesForApi
      .filter((m) => m.role === "user")
      .at(-1);
    const memoryContext = includeFullChatContext
      ? await this.memoryManager.buildPromptContext(lastUserMessage?.content)
      : "";
    const selectedSkills = includeFullChatContext
      ? await this.selectWorkflowSkills({
          lastUserMessage,
          item: hasCurrentItem ? item : undefined,
        })
      : [];
    ensureSendingSessionTracked();

    // Keep the large stable paper/tool instructions at the start of the request,
    // and keep changing runtime state at the end so prompt-cache prefixes survive.
    const buildRuntimeSystemPrompt = (
      _currentMessages: ChatMessage[],
      _session?: ChatSession,
      runtimeState?: {
        currentIteration?: number;
        remainingIterations?: number;
        maxIterations: number;
        forceFinalAnswer: boolean;
      },
    ) => {
      const prompt = this.buildToolCallingRuntimeSystemPrompt({
        memoryContext,
        selectedSkills,
        searchScope: selectedSearchScope,
        searchToolMode: getSearchToolPromptMode(
          tools,
          searchScopeGateEnabled && !selectedSearchScope,
        ),
        sendingSession,
        runtimeState,
      });
      return noteSummaryContext
        ? `${prompt}\n\n${buildNoteSummaryRuntimeInstruction(noteSummaryContext)}`
        : prompt;
    };

    const paperContextPrompt = this.buildToolCallingStableSystemPrompt({
      paperStructure,
      hasCurrentItem: hasPromptPaperContext,
      item: hasPromptPaperContext ? item : undefined,
      searchToolMode: getStableSearchToolMode(),
      presentationToolMode: getPresentationToolPromptMode(tools),
    });
    const runtimeContextPrompt = buildRuntimeSystemPrompt(
      messagesForApi,
      sendingSession,
      {
        maxIterations: normalizeAgentMaxPlanningIterations(
          getPref("agentMaxPlanningIterations") as number | undefined,
        ),
        forceFinalAnswer: false,
      },
    );

    const messagesWithContext: ChatMessage[] = [
      {
        id: "paper-context",
        role: "system",
        content: paperContextPrompt,
        timestamp: Date.now(),
      },
      ...messagesForApi,
      buildCacheCheckpointMessage(),
      buildRuntimeContextMessage(runtimeContextPrompt),
    ];

    // Tool calling retries each failed model request in place so completed tool
    // results remain in currentMessages and are never executed a second time.
    const currentProvider = _provider as AIProvider & ToolCallingProvider;
    configureOpenAIResponsesProviderForSession(
      currentProvider,
      sendingSession.id,
    );

    try {
      onProviderUsed(currentProvider.config.id);
      ensureSendingSessionTracked();

      if (!preserveToolExecutionState) {
        removeApiOnlyModelContextMessagesForTurn(
          sendingSession,
          assistantMessage.id,
        );
      }
      const attemptMessagesWithContext = messagesWithContext.map((message) => ({
        ...message,
      }));
      // Tracks the runtime state of the most recent prompt build so a
      // mid-iteration reroute resync does not drop iteration/final-answer info.
      let latestRuntimeState:
        | {
            currentIteration?: number;
            remainingIterations?: number;
            maxIterations: number;
            forceFinalAnswer: boolean;
          }
        | undefined = {
        maxIterations: normalizeAgentMaxPlanningIterations(
          getPref("agentMaxPlanningIterations") as number | undefined,
        ),
        forceFinalAnswer: false,
      };
      const refreshSearchToolsForCurrentModel = () => {
        const nextTools = buildToolsForCurrentSearchScope(currentProvider);
        tools.splice(0, tools.length, ...nextTools);
      };
      const syncModelSpecificRequestContext = () => {
        const isDeepSeek = isDeepSeekToolPromptCacheTarget(currentProvider);
        const useStableDeepSeekCatalog = isDeepSeek && !searchScopeGateEnabled;
        const paperContextMessage = attemptMessagesWithContext.find(
          (message) => message.id === "paper-context",
        );
        if (paperContextMessage) {
          paperContextMessage.content = useStableDeepSeekCatalog
            ? `${paperContextPrompt}\n\n${buildStableToolCatalogForPromptCache(turnStartTools)}`
            : paperContextPrompt;
        }
        for (
          let index = attemptMessagesWithContext.length - 1;
          index >= 0;
          index--
        ) {
          if (
            attemptMessagesWithContext[index].id === "cache-checkpoint" ||
            attemptMessagesWithContext[index].id === "runtime-context"
          ) {
            attemptMessagesWithContext.splice(index, 1);
          }
        }
        if (!useStableDeepSeekCatalog) {
          attemptMessagesWithContext.push(
            buildCacheCheckpointMessage(),
            buildRuntimeContextMessage(
              buildRuntimeSystemPrompt(
                attemptMessagesWithContext,
                sendingSession,
                latestRuntimeState,
              ),
            ),
          );
        } else if (noteSummaryContext) {
          // DeepSeek keeps the large tool catalog in the stable prefix, but a
          // note-summary action still needs its changing destination and
          // noteCreated state on every model round.
          attemptMessagesWithContext.push(
            buildCacheCheckpointMessage(),
            buildRuntimeContextMessage(
              buildRuntimeSystemPrompt(
                attemptMessagesWithContext,
                sendingSession,
                latestRuntimeState,
              ),
            ),
          );
        }
      };
      syncModelSpecificRequestContext();
      const historyIds = new Set(messagesForApi.map((message) => message.id));
      const requestOverhead = estimateRequestTokens(
        attemptMessagesWithContext.filter(
          (message) => !historyIds.has(message.id),
        ),
        tools,
        currentProvider.config.systemPrompt,
      );
      const compacted = await getContextManager().compactBeforeSendIfNeeded(
        requestContextSession,
        undefined,
        {
          additionalTokens: requestOverhead,
          provider: currentProvider,
          abortSignal,
        },
      );
      if (compacted) {
        const requestOnlyHistory = messagesForApi.filter(
          (message) => message.id === assistantMessage.id,
        );
        const freshHistory = applyQuotedMessagesToModelRequest(
          getContextManager()
            .filterMessages(requestContextSession)
            .messages.filter((message) => message.id !== assistantMessage.id),
        );
        const firstHistoryIndex = attemptMessagesWithContext.findIndex(
          (message) => historyIds.has(message.id),
        );
        for (
          let index = attemptMessagesWithContext.length - 1;
          index >= 0;
          index--
        ) {
          if (historyIds.has(attemptMessagesWithContext[index].id))
            attemptMessagesWithContext.splice(index, 1);
        }
        attemptMessagesWithContext.splice(
          Math.max(1, firstHistoryIndex),
          0,
          ...freshHistory,
          ...requestOnlyHistory,
        );
        if (persistCompaction) {
          sendingSession.contextSummary = requestContextSession.contextSummary;
          sendingSession.contextState = requestContextSession.contextState;
          await this.sessionStorage.updateSessionMeta(sendingSession);
          await this.insertSystemNotice(
            sendingSession,
            "上下文已自动压缩，较早的聊天内容已合并为摘要。",
            { notify: false },
          );
        }
        syncModelSpecificRequestContext();
      }
      const searchScopeGate: SearchScopeGateConfig = {
        onScopeSelected: (scope) => {
          selectedSearchScope = scope;
          refreshSearchToolsForCurrentModel();
          syncModelSpecificRequestContext();
        },
      };
      const runtimePromptBuilder = (
        currentMessages: ChatMessage[],
        session: ChatSession,
        runtimeState?: {
          currentIteration?: number;
          remainingIterations?: number;
          maxIterations: number;
          forceFinalAnswer: boolean;
        },
      ) => {
        latestRuntimeState = runtimeState ?? latestRuntimeState;
        return isDeepSeekToolPromptCacheTarget(currentProvider) &&
          !searchScopeGateEnabled &&
          !noteSummaryContext
          ? null
          : buildRuntimeSystemPrompt(currentMessages, session, runtimeState);
      };

      const executeProviderRequest = async <T>(
        operation: () => Promise<T>,
      ): Promise<T> => {
        assertRequestFitsContext(
          attemptMessagesWithContext,
          sendingSession,
          tools,
          currentProvider.config.systemPrompt,
          currentProvider,
        );
        const runOperationWithHostedSearchGuard = async (): Promise<T> => {
          ensureSendingSessionTracked();
          const hostedSearchesBeforeAttempt = countHostedWebSearchResults(
            sendingSession.toolExecutionState?.results || [],
          );
          try {
            return await operation();
          } catch (error) {
            const hostedSearchesAfterAttempt = countHostedWebSearchResults(
              sendingSession.toolExecutionState?.results || [],
            );
            if (hostedSearchesAfterAttempt > hostedSearchesBeforeAttempt) {
              const guardedError = (
                error instanceof Error ? error : new Error(String(error))
              ) as RetryGuardedError;
              guardedError[SUPPRESS_AUTOMATIC_RETRY] = true;
              throw guardedError;
            }
            throw error;
          }
        };

        return providerManager.executeWithRetry(
          currentProvider,
          async () => {
            try {
              return await runOperationWithHostedSearchGuard();
            } catch (error) {
              if (
                error instanceof Error &&
                (error as RetryGuardedError)[SUPPRESS_AUTOMATIC_RETRY] === true
              ) {
                throw error;
              }
              throw error;
            }
          },
          this.createProviderRetryOptions(abortSignal),
        );
      };

      if (providerSupportsStreamingToolCalling(currentProvider)) {
        ztoolkit.log(
          `[Tool Calling] Using streaming mode with ${currentProvider.getName()}`,
        );
        await this.sendMessageWithStreamingToolCalling(
          currentProvider,
          attemptMessagesWithContext,
          assistantMessage,
          pdfWasAttached,
          summaryTriggered,
          tools,
          paperStructure,
          item?.libraryID ?? this.currentItemLibraryID ?? undefined,
          sendingSession,
          sessionRunId,
          runtimePromptBuilder,
          executeProviderRequest,
          preserveToolExecutionState,
          lockedToolItemKey,
          noteSummaryContext,
          searchScopeGate,
          abortSignal,
          presentationAuthorization,
          presentationLaunchSession,
          { pdfAttachment, pdfAttachmentMessageId: lastUserMessage?.id },
        );
      } else {
        ztoolkit.log(
          `[Tool Calling] Using non-streaming mode with ${currentProvider.getName()}`,
        );
        await this.sendMessageWithNonStreamingToolCalling(
          currentProvider,
          attemptMessagesWithContext,
          assistantMessage,
          pdfWasAttached,
          summaryTriggered,
          tools,
          paperStructure,
          item?.libraryID ?? this.currentItemLibraryID ?? undefined,
          sendingSession,
          sessionRunId,
          runtimePromptBuilder,
          executeProviderRequest,
          preserveToolExecutionState,
          lockedToolItemKey,
          noteSummaryContext,
          searchScopeGate,
          abortSignal,
          presentationAuthorization,
          presentationLaunchSession,
          { pdfAttachment, pdfAttachmentMessageId: lastUserMessage?.id },
        );
      }

      return true;
    } catch (error) {
      if (error instanceof SessionRunInvalidatedError) {
        return null;
      }
      if (
        isAbortError(error) &&
        (isAbortRequested(abortSignal) ||
          !this.isSessionTracked(sendingSession, sessionRunId))
      ) {
        return null;
      }
      ztoolkit.log("[Tool Calling] Model request failed after retries:", error);

      await this.finalizeFailedAssistantMessage(
        sendingSession,
        assistantMessage,
        null,
      );

      const errorMessage: ChatMessage = {
        id: this.generateId(),
        role: "error",
        content: getErrorMessage(error),
        timestamp: Date.now(),
      };
      sendingSession.messages.push(errorMessage);
      await this.sessionStorage.insertMessage(sendingSession.id, errorMessage);
      await this.sessionStorage.updateSessionMeta(sendingSession);

      if (this.isSessionActive(sendingSession)) {
        this.onError?.(
          error instanceof Error ? error : new Error(String(error)),
        );
        this.onMessageUpdate?.(sendingSession.messages);
      }

      // The user message has already been persisted into the session.
      // Keep tool-calling failure semantics aligned with the non-tool path so
      // the UI does not treat this as an unaccepted draft.
      return false;
    }
  }

  /**
   * 转义 XML 特殊字符，防止 XSS/XML 注入
   */
  private escapeXml(str: string): string {
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  /**
   * 格式化工具调用卡片（用于 UI 显示）
   */
  private formatToolCallCard(
    toolName: string,
    args: string,
    status: "calling" | "completed" | "error",
    resultPreview?: string,
    options?: {
      expandStateId?: string;
      resultPreviewMaxLength?: number;
      showResultWhileCalling?: boolean;
      presentationArtifact?: PresentationToolCardArtifact;
      presentationProgress?: PresentationCardProgress;
    },
  ): string {
    const statusIcon =
      status === "calling" ? "⏳" : status === "completed" ? "✓" : "✗";
    const statusText =
      status === "calling"
        ? getString("tool-status-calling")
        : status === "completed"
          ? getString("tool-status-done")
          : getString("tool-status-error");

    // 解析参数用于显示
    const normalizedToolName = toolName.trim().replace(/^[^A-Za-z0-9_-]+/u, "");
    const isSearchTool =
      normalizedToolName === "web_search" ||
      normalizedToolName === "search_scholarly_sources";
    let argsDisplay = "";
    try {
      const parsed = JSON.parse(args);
      if (isSearchTool) {
        argsDisplay = args.trim();
      } else {
        argsDisplay = Object.entries(parsed)
          .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
          .join(", ");
        if (argsDisplay.length > 60) {
          argsDisplay = argsDisplay.substring(0, 57) + "...";
        }
      }
    } catch {
      if (isSearchTool) {
        argsDisplay = args;
      } else {
        argsDisplay = args.length > 60 ? args.substring(0, 57) + "..." : args;
      }
    }

    // 转义所有用户输入，防止 XSS/XML 注入
    const escapedToolName = this.escapeXml(toolName);
    const escapedArgs = this.escapeXml(argsDisplay);
    const escapedExpandStateId = options?.expandStateId
      ? this.escapeXml(options.expandStateId)
      : "";
    const presentationProgress = options?.presentationProgress;
    const escapedPresentationPhase = presentationProgress?.phase
      ? this.escapeXml(presentationProgress.phase)
      : "";
    const escapedPresentationStage = presentationProgress?.stage
      ? this.escapeXml(presentationProgress.stage)
      : "";
    const escapedPresentationMessage = presentationProgress
      ? this.escapeXml(presentationProgress.message)
      : "";
    const resultPreviewMaxLength =
      options?.resultPreviewMaxLength ?? (isSearchTool ? 4000 : 100);
    const escapedResult = resultPreview
      ? this.escapeXml(
          resultPreview.length > resultPreviewMaxLength
            ? resultPreview.substring(0, resultPreviewMaxLength - 3) + "..."
            : resultPreview,
        )
      : "";
    const artifact = options?.presentationArtifact;
    const escapedArtifactPath = artifact?.path
      ? this.escapeXml(artifact.path)
      : "";
    const escapedPreviewPaths = (artifact?.previewPaths || [])
      .filter(
        (path): path is string => typeof path === "string" && path.length > 0,
      )
      .slice(0, 6)
      .map((path) => this.escapeXml(path));
    const escapedAttachmentItemID = Number.isSafeInteger(
      artifact?.attachmentItemID,
    )
      ? String(artifact?.attachmentItemID)
      : "";
    const escapedArtifactToolCallId = artifact?.toolCallId
      ? this.escapeXml(artifact.toolCallId)
      : "";

    // 使用特殊标记格式，便于 MessageRenderer 识别和渲染
    let card = `\n<tool-call status="${status}"${
      escapedExpandStateId ? ` expand-key="${escapedExpandStateId}"` : ""
    }${
      presentationProgress &&
      escapedPresentationPhase &&
      escapedPresentationStage
        ? ` presentation-phase="${escapedPresentationPhase}" presentation-stage="${escapedPresentationStage}" presentation-message="${escapedPresentationMessage}" presentation-started-at="${presentationProgress.startedAt}" presentation-stage-started-at="${presentationProgress.stageStartedAt}" presentation-updated-at="${presentationProgress.updatedAt}"`
        : ""
    }>\n`;
    card += `<tool-name>${statusIcon} ${escapedToolName}</tool-name>\n`;
    if (escapedArgs) {
      card += `<tool-args>${escapedArgs}</tool-args>\n`;
    }
    card += `<tool-status>${statusText}</tool-status>\n`;
    if (
      escapedResult &&
      (status !== "calling" || options?.showResultWhileCalling)
    ) {
      card += `<tool-result>${escapedResult}</tool-result>\n`;
    }
    if (
      escapedArtifactToolCallId &&
      (escapedArtifactPath || escapedPreviewPaths.length > 0)
    ) {
      card += `<presentation-artifact${` tool-call-id="${escapedArtifactToolCallId}"`}${
        escapedArtifactPath ? ` path="${escapedArtifactPath}"` : ""
      }${
        escapedAttachmentItemID
          ? ` attachment-item-id="${escapedAttachmentItemID}"`
          : ""
      } draft="${artifact?.isDraft ? "true" : "false"}">\n`;
      for (const previewPath of escapedPreviewPaths) {
        card += `<presentation-preview path="${previewPath}"/>\n`;
      }
      card += `</presentation-artifact>\n`;
    }
    card += `</tool-call>\n`;

    return card;
  }

  private stripPendingToolCallCards(content: string): string {
    return stripPendingAndIncompleteToolCallContent(content);
  }

  private hasPendingToolCallCards(content: string): boolean {
    return /<tool-call status="calling">[\s\S]*?<\/tool-call>/.test(content);
  }

  /**
   * A cancelled presentation removes its uncommitted files from disk. Keep
   * the app-owned card identity for the interrupted UI, but do not persist
   * file references that would render a dead preview or open action. A
   * completed attachment (or a generated, unattached-but-available result)
   * is terminal and must remain usable.
   */
  private clearCancelledPresentationDraftArtifacts(
    artifacts: readonly PresentationToolCardArtifact[] | undefined,
  ): PresentationToolCardArtifact[] {
    return (artifacts || []).map((artifact) => {
      if (isTerminalPresentationArtifact(artifact)) {
        return artifact;
      }
      return {
        ...artifact,
        path: undefined,
        previewPaths: undefined,
      };
    });
  }

  /**
   * 流式 Tool Calling - 边输出边调用工具
   * 实现类似 Claude Code 的效果：实时显示文本和工具调用状态
   */
  private async sendMessageWithStreamingToolCalling(
    provider: ToolCallingProvider & {
      streamChatCompletionWithTools: NonNullable<
        ToolCallingProvider["streamChatCompletionWithTools"]
      >;
    },
    currentMessages: ChatMessage[],
    assistantMessage: ChatMessage,
    pdfWasAttached: boolean,
    summaryTriggered: boolean,
    tools: ToolDefinition[],
    paperStructure: Awaited<
      ReturnType<typeof getPdfToolManager.prototype.extractAndParsePaper>
    >,
    currentItemLibraryID: number | undefined,
    sendingSession: ChatSession,
    sessionRunId: number,
    buildSystemPrompt:
      | ((
          currentMessages: ChatMessage[],
          session: ChatSession,
          runtimeState?: {
            currentIteration?: number;
            remainingIterations?: number;
            maxIterations: number;
            forceFinalAnswer: boolean;
          },
        ) => string | null)
      | undefined,
    executeProviderRequest: <T>(
      operation: () => Promise<T>,
      onProviderRerouted?: () => void,
    ) => Promise<T>,
    preserveToolExecutionState: boolean,
    lockedToolItemKey?: string,
    noteSummaryContext?: NoteSummaryContext,
    searchScopeGate?: SearchScopeGateConfig,
    abortSignal?: AbortSignal,
    presentationAuthorization?: PresentationLaunchAuthorization,
    presentationLaunchSession?: PresentationToolLaunchSession,
    requestOptions?: ToolCallingOptions,
  ): Promise<void> {
    await this.agentRuntime.executeStreamingToolLoop({
      provider,
      requestOptions,
      currentMessages,
      assistantMessage,
      pdfWasAttached,
      summaryTriggered,
      tools,
      paperStructure,
      sendingSession,
      currentItemKey: sendingSession.lastActiveItemKey,
      currentItemLibraryID,
      sessionRunId,
      abortSignal,
      executeProviderRequest,
      preserveToolExecutionState,
      lockedToolItemKey,
      noteSummaryContext,
      searchScopeGate,
      refreshSystemPrompt: buildSystemPrompt,
      presentationAuthorization,
      presentationLaunchSession,
    });
    clearRetryableFailureState(sendingSession);
    await this.sessionStorage.updateSessionMeta(sendingSession);
  }

  /**
   * 非流式 Tool Calling - 等待完整响应后再继续
   * 使用与流式相同的累积显示逻辑
   */
  private async sendMessageWithNonStreamingToolCalling(
    provider: ToolCallingProvider,
    currentMessages: ChatMessage[],
    assistantMessage: ChatMessage,
    pdfWasAttached: boolean,
    summaryTriggered: boolean,
    tools: ToolDefinition[],
    paperStructure: Awaited<
      ReturnType<typeof getPdfToolManager.prototype.extractAndParsePaper>
    >,
    currentItemLibraryID: number | undefined,
    sendingSession: ChatSession,
    sessionRunId: number,
    buildSystemPrompt:
      | ((
          currentMessages: ChatMessage[],
          session: ChatSession,
          runtimeState?: {
            currentIteration?: number;
            remainingIterations?: number;
            maxIterations: number;
            forceFinalAnswer: boolean;
          },
        ) => string | null)
      | undefined,
    executeProviderRequest: <T>(
      operation: () => Promise<T>,
      onProviderRerouted?: () => void,
    ) => Promise<T>,
    preserveToolExecutionState: boolean,
    lockedToolItemKey?: string,
    noteSummaryContext?: NoteSummaryContext,
    searchScopeGate?: SearchScopeGateConfig,
    abortSignal?: AbortSignal,
    presentationAuthorization?: PresentationLaunchAuthorization,
    presentationLaunchSession?: PresentationToolLaunchSession,
    requestOptions?: ToolCallingOptions,
  ): Promise<void> {
    await this.agentRuntime.executeNonStreamingToolLoop({
      provider,
      requestOptions,
      currentMessages,
      assistantMessage,
      pdfWasAttached,
      summaryTriggered,
      tools,
      paperStructure,
      sendingSession,
      currentItemKey: sendingSession.lastActiveItemKey,
      currentItemLibraryID,
      sessionRunId,
      abortSignal,
      executeProviderRequest,
      preserveToolExecutionState,
      lockedToolItemKey,
      noteSummaryContext,
      searchScopeGate,
      refreshSystemPrompt: buildSystemPrompt,
      presentationAuthorization,
      presentationLaunchSession,
    });
    clearRetryableFailureState(sendingSession);
    await this.sessionStorage.updateSessionMeta(sendingSession);
  }

  async cancelCurrentTurn(): Promise<boolean> {
    await this.init();

    const sessionId = this.currentSession?.id;
    if (!sessionId) {
      return false;
    }

    return this.cancelTrackedSessionTurn(sessionId);
  }

  async cancelSessionTurn(sessionId: string): Promise<boolean> {
    await this.init();

    return this.cancelTrackedSessionTurn(sessionId);
  }

  private async cancelTrackedSessionTurn(sessionId: string): Promise<boolean> {
    const session = this.getTrackedSessionById(sessionId);
    if (!session) return false;

    const activeRunId = this.activeSessionRunIds.get(session.id);
    const hasActiveRun = activeRunId !== undefined;
    const pendingApprovalCount =
      session.toolApprovalState?.pendingRequests.length || 0;
    const pendingUserInputCount =
      session.userInputRequestState?.pendingRequests.length || 0;
    const interruptedMessages = session.messages.filter(
      (message) =>
        message.role === "assistant" &&
        (message.streamingState === "in_progress" ||
          this.hasPendingToolCallCards(message.content)),
    );

    if (
      !hasActiveRun &&
      interruptedMessages.length === 0 &&
      !session.executionPlan &&
      pendingApprovalCount === 0 &&
      pendingUserInputCount === 0
    ) {
      return false;
    }

    // Stop any next provider request immediately. If a write-class tool is
    // already running, keep the run tracked just long enough to persist its
    // result before invalidating and cleaning the interrupted turn.
    this.activeSessionAbortControllers.get(session.id)?.abort();

    if (pendingApprovalCount > 0) {
      getToolPermissionManager().denyPendingApprovals({
        sessionId: session.id,
        reason:
          "Pending tool approvals were denied because the user cancelled the current turn.",
      });
    }
    if (pendingUserInputCount > 0) {
      this.agentRuntime.cancelPendingUserInputRequests(session.id);
    }
    if (hasActiveRun) {
      await this.agentRuntime.waitForPendingMutatingToolExecutions(session.id);
    }
    const currentRunId = this.activeSessionRunIds.get(session.id);
    if (
      activeRunId !== undefined &&
      currentRunId !== undefined &&
      currentRunId !== activeRunId
    ) {
      return true;
    }
    if (activeRunId === undefined || currentRunId === activeRunId) {
      this.invalidateSessionRun(session.id);
    }

    const now = Date.now();
    let toolContextChanged = false;
    const completedToolItemKeys = [
      ...collectTrustedSourceTargets(session.toolExecutionState?.results || [])
        .itemKeys,
    ];
    for (const message of interruptedMessages) {
      toolContextChanged =
        retainCompletedApiOnlyModelContextMessagesForTurn(
          session,
          message.id,
        ) || toolContextChanged;
      const cleanedContent = this.stripPendingToolCallCards(message.content);
      const sanitizedEvidence = sanitizeEvidenceReferences(
        cleanedContent,
        message.evidence || [],
      );
      const hasPresentationArtifacts = Boolean(
        message.presentationArtifacts?.length,
      );
      if (
        !sanitizedEvidence.content &&
        !message.reasoning?.trim() &&
        !hasPresentationArtifacts
      ) {
        // Mirror finalizeFailedAssistantMessage: drop an empty interrupted
        // placeholder instead of persisting UI text that would later be
        // projected into model context as fabricated assistant output.
        const messageIndex = session.messages.findIndex(
          (entry) => entry.id === message.id,
        );
        if (messageIndex >= 0) {
          session.messages.splice(messageIndex, 1);
        }
        await this.sessionStorage.deleteMessage(session.id, message.id);
        continue;
      }
      message.content = sanitizedEvidence.content;
      message.evidence = sanitizedEvidence.referencedRecords.length
        ? sanitizedEvidence.referencedRecords
        : undefined;
      const sourceItemKeys = normalizeSourceItemKeys([
        ...(message.sourceItemKeys || []),
        ...completedToolItemKeys,
      ]);
      message.sourceItemKeys = sourceItemKeys.length
        ? sourceItemKeys
        : undefined;
      message.presentationArtifacts =
        this.clearCancelledPresentationDraftArtifacts(
          message.presentationArtifacts,
        );
      message.streamingState = "interrupted";
      message.timestamp = now;
      await this.sessionStorage.updateMessageContent(
        session.id,
        message.id,
        message.content,
        message.reasoning,
        {
          streamingState: "interrupted",
          evidence: message.evidence || [],
          sourceItemKeys,
          presentationArtifacts: message.presentationArtifacts || [],
        },
      );
    }

    session.executionPlan = undefined;
    if (!session.toolExecutionState?.results.length) {
      session.toolExecutionState = undefined;
    }
    session.toolApprovalState = undefined;
    session.userInputRequestState = undefined;
    session.updatedAt = now;
    if (toolContextChanged) {
      await this.sessionStorage.saveSession(session);
    } else {
      await this.sessionStorage.updateSessionMeta(session);
    }

    if (this.isSessionActive(session)) {
      this.onExecutionPlanUpdate?.(session.executionPlan);
      this.onMessageUpdate?.(session.messages);
    }

    return true;
  }

  /**
   * 截断指定用户消息之后的会话内容，保留该用户消息本身，用于编辑重发。
   */
  async truncateSessionAfterUserMessage(
    sessionId: string,
    userMessageId: string,
  ): Promise<boolean> {
    await this.init();

    const session = this.getTrackedSessionById(sessionId);
    if (!session) return false;

    const userIndex = session.messages.findIndex(
      (message) => message.id === userMessageId && message.role === "user",
    );
    if (userIndex < 0) return false;

    const deleteStartIndex = userIndex + 1;
    const hasStreamingTurn = session.messages
      .slice(deleteStartIndex)
      .some((message) => message.streamingState === "in_progress");

    if (hasStreamingTurn || this.activeSessionRunIds.has(sessionId)) {
      await this.cancelSessionTurn(sessionId);
    }

    const refreshed = this.getTrackedSessionById(sessionId);
    if (!refreshed) return false;

    const refreshedUserIndex = refreshed.messages.findIndex(
      (message) => message.id === userMessageId && message.role === "user",
    );
    if (refreshedUserIndex < 0) return false;

    const refreshedDeleteStartIndex = refreshedUserIndex + 1;
    const messagesToDelete = refreshed.messages.slice(
      refreshedDeleteStartIndex,
    );
    const deletingActiveTail =
      refreshedDeleteStartIndex < refreshed.messages.length;

    if (deletingActiveTail || messagesToDelete.length > 0) {
      getToolPermissionManager().denyPendingApprovals({
        sessionId: refreshed.id,
        reason:
          "Pending tool approvals were denied because the conversation was edited.",
      });
      this.agentRuntime.cancelPendingUserInputRequests(refreshed.id);
    }

    for (const message of [...messagesToDelete].reverse()) {
      await this.sessionStorage.deleteMessage(refreshed.id, message.id);
    }

    if (messagesToDelete.length > 0) {
      refreshed.messages.splice(refreshedDeleteStartIndex);
    }
    this.notifyConversationDeletion(refreshed.id, messagesToDelete);

    refreshed.executionPlan = undefined;
    refreshed.toolApprovalState = undefined;
    refreshed.userInputRequestState = undefined;
    if (!refreshed.toolExecutionState?.results.length) {
      refreshed.toolExecutionState = undefined;
    }
    clearRetryableFailureState(refreshed);
    refreshed.updatedAt = Date.now();
    await this.sessionStorage.updateSessionMeta(refreshed);

    if (this.isSessionActive(refreshed)) {
      this.onExecutionPlanUpdate?.(refreshed.executionPlan);
      this.onMessageUpdate?.(refreshed.messages);
    }

    return true;
  }

  hasActiveSessionTurn(sessionId: string): boolean {
    return this.activeSessionRunIds.has(sessionId);
  }

  /**
   * 删除一轮对话（用户问题及其后的助手/工具消息，直到下一条用户消息）。
   */
  async deleteConversationTurn(
    sessionId: string,
    assistantMessageId: string,
  ): Promise<boolean> {
    await this.init();

    const session = this.getTrackedSessionById(sessionId);
    if (!session) return false;

    const slice = resolveConversationTurnSlice(
      session.messages,
      assistantMessageId,
    );
    if (!slice) return false;

    const { start, end } = slice;
    const deletingActiveTail = end === session.messages.length;
    const hasStreamingTurn = session.messages
      .slice(start, end)
      .some((message) => message.streamingState === "in_progress");

    if (hasStreamingTurn) {
      await this.cancelSessionTurn(sessionId);
    } else if (deletingActiveTail && this.activeSessionRunIds.has(sessionId)) {
      this.invalidateSessionRun(sessionId, { abort: true });
    }

    const refreshed = this.getTrackedSessionById(sessionId);
    if (!refreshed) return false;

    const refreshedSlice = resolveConversationTurnSlice(
      refreshed.messages,
      assistantMessageId,
    );
    if (!refreshedSlice) return false;

    const messagesToDelete = refreshed.messages.slice(
      refreshedSlice.start,
      refreshedSlice.end,
    );
    if (messagesToDelete.length === 0) return false;

    if (deletingActiveTail) {
      getToolPermissionManager().denyPendingApprovals({
        sessionId: refreshed.id,
        reason:
          "Pending tool approvals were denied because the conversation turn was deleted.",
      });
      this.agentRuntime.cancelPendingUserInputRequests(refreshed.id);
    }

    for (const message of [...messagesToDelete].reverse()) {
      await this.sessionStorage.deleteMessage(refreshed.id, message.id);
    }

    refreshed.messages.splice(
      refreshedSlice.start,
      refreshedSlice.end - refreshedSlice.start,
    );
    this.notifyConversationDeletion(refreshed.id, messagesToDelete);
    refreshed.executionPlan =
      deletingActiveTail && refreshed.executionPlan
        ? undefined
        : refreshed.executionPlan;
    if (deletingActiveTail) {
      refreshed.toolApprovalState = undefined;
      refreshed.userInputRequestState = undefined;
      if (!refreshed.toolExecutionState?.results.length) {
        refreshed.toolExecutionState = undefined;
      }
    }
    clearRetryableFailureState(refreshed);
    refreshed.updatedAt = Date.now();
    await this.sessionStorage.updateSessionMeta(refreshed);

    if (this.isSessionActive(refreshed)) {
      if (deletingActiveTail) {
        this.onExecutionPlanUpdate?.(refreshed.executionPlan);
      }
      this.onMessageUpdate?.(refreshed.messages);
    }

    return true;
  }

  /**
   * 清空当前会话
   */
  async clearCurrentSession(): Promise<void> {
    return this.enqueueSessionNavigation(() =>
      this.clearCurrentSessionLocked(),
    );
  }

  private async clearCurrentSessionLocked(): Promise<void> {
    if (!this.currentSession) return;

    const clearedSession = this.createClearedSession(this.currentSession);
    getToolPermissionManager().denyPendingApprovals({
      sessionId: clearedSession.id,
      reason:
        "Pending tool approvals were denied because the session was cleared.",
    });
    this.agentRuntime.cancelPendingUserInputRequests(clearedSession.id);
    this.invalidateSessionRun(clearedSession.id, { abort: true });
    this.currentSession = clearedSession;
    this.applySessionItemContext(clearedSession);

    await this.sessionStorage.deleteAllMessages(clearedSession.id);
    this.notifyConversationDeletion(clearedSession.id);
    void getAntigravityService()
      .clearSession(clearedSession.id)
      .catch(() => undefined);
    void getCodexService()
      .clearSession(clearedSession.id)
      .catch(() => undefined);
    await this.sessionStorage.updateSessionMeta(clearedSession);
    this.onExecutionPlanUpdate?.(clearedSession.executionPlan);
    this.onMessageUpdate?.(clearedSession.messages);

    ztoolkit.log("Current session cleared");
  }

  /**
   * 检查是否有PDF附件
   */
  async hasPdfAttachment(item: Zotero.Item): Promise<boolean> {
    return this.pdfExtractor.hasPdfAttachment(item);
  }

  /**
   * 获取选中的PDF文本
   */
  getSelectedText(): string | null {
    return this.pdfExtractor.getSelectedTextFromReader();
  }

  /**
   * 获取PDF提取器
   */
  getPdfExtractor(): PdfExtractor {
    return this.pdfExtractor;
  }

  /**
   * 生成唯一ID
   */
  private generateId(): string {
    return generateTimestampId();
  }

  private toolApprovalCoordinator?: ToolApprovalCoordinator;

  /** Lazy for the same Object.create-based white-box tests as approvals. */
  private get approvals(): ToolApprovalCoordinator {
    if (!this.toolApprovalCoordinator) {
      this.toolApprovalCoordinator = new ToolApprovalCoordinator({
        getTrackedSessionById: (sessionId) =>
          this.getTrackedSessionById(sessionId),
        getSessionStorage: () => this.sessionStorage,
        isSessionActive: (session) => this.isSessionActive(session),
        isSessionRunActive: (sessionId) =>
          this.activeSessionRunIds.has(sessionId),
        notifyExecutionPlanUpdate: (session) => {
          this.onExecutionPlanUpdate?.(session.executionPlan);
        },
        emitRuntimeEvent: (event) => {
          this.onRuntimeEvent?.(event);
        },
      });
    }
    return this.toolApprovalCoordinator;
  }

  private handleApprovalRequested(approvalRequest: ToolApprovalRequest): void {
    this.approvals.handleApprovalRequested(approvalRequest);
  }

  private handleApprovalResolved(
    approvalRequest: ToolApprovalRequest,
    decision: ToolPermissionDecision,
  ): void {
    this.approvals.handleApprovalResolved(approvalRequest, decision);
  }

  private getTrackedSessionById(sessionId?: string): ChatSession | null {
    if (!sessionId) {
      return null;
    }
    const streamingSession = this.streamingSessions.get(sessionId);
    if (streamingSession) {
      return streamingSession;
    }
    if (this.currentSession?.id === sessionId) {
      return this.currentSession;
    }
    return null;
  }

  private createClearedSession(session: ChatSession): ChatSession {
    const now = Date.now();
    return {
      id: session.id,
      createdAt: session.createdAt,
      updatedAt: now,
      lastActiveItemKey: null,
      lastActiveItemLibraryID: undefined,
      messages: [],
      contextSummary: undefined,
      contextState: undefined,
      executionPlan: undefined,
      toolExecutionState: undefined,
      toolApprovalState: undefined,
      userInputRequestState: undefined,
      memoryExtractedAt: undefined,
      memoryExtractedMsgCount: undefined,
      selectedTier: session.selectedTier,
      resolvedModelId: session.resolvedModelId,
      lastRetryableUserMessageId: undefined,
      lastRetryableErrorMessageId: undefined,
      lastRetryableFailedModelId: undefined,
    };
  }

  private isDraftSession(session: ChatSession): boolean {
    return !session.messages.some(
      (message) => message.role === "user" && !message.apiOnly,
    );
  }

  private applySessionItemContext(session: ChatSession | null): void {
    this.currentItemKey = session?.lastActiveItemKey ?? null;
    this.currentItemLibraryID = this.currentItemKey
      ? (session?.lastActiveItemLibraryID ?? Zotero.Libraries.userLibraryID)
      : null;
    getPdfToolManager().setCurrentItemKey(this.currentItemKey);
  }

  private reconcileApprovalState(session: ChatSession | null): void {
    this.approvals.reconcileApprovalState(session);
  }

  private reconcileUserInputRequestState(session: ChatSession | null): void {
    this.approvals.reconcileUserInputRequestState(session);
  }

  /**
   * 销毁
   */
  async destroy(): Promise<void> {
    await this.stopSearchHistoryBackfill();
    await this.memoryManager.flushOnDestroy(this.currentSession);
    if (this.currentSession) {
      await this.sessionStorage.updateSessionMeta(this.currentSession);
    }
    getToolPermissionManager().removeApprovalObserver(this.approvalObserver);
    this.currentSession = null;
    this.currentItemKey = null;
    this.currentItemLibraryID = null;
    for (const abortController of this.activeSessionAbortControllers.values()) {
      abortController.abort();
    }
    this.sessionRunCounters.clear();
    this.activeSessionRunIds.clear();
    this.activeSessionAbortControllers.clear();
    this.streamingSessions.clear();
    getPdfToolManager().setCurrentItemKey(null);
    this.memoryManager.clear();
    this.initialized = false;
  }
}
