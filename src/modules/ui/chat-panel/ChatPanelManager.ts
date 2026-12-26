/**
 * ChatPanelManager - Main panel lifecycle and coordination
 */

import { config } from "../../../../package.json";
import { getString } from "../../../utils/locale";
import { ChatManager, type ChatMessage, type ChatSession } from "../../chat";
import { stopExistingSearchBackfillForShutdown } from "../../chat/search/SearchBackfillShutdown";
import type {
  ExecutionPlan,
  ImageAttachment,
  FileAttachment,
  QuotedMessageRef,
  ToolApprovalState,
  AgentRuntimeToolCompletedEvent,
} from "../../../types/chat";
import type {
  RequestUserInputResponse,
  ToolApprovalResolution,
} from "../../../types/tool";
import { getAuthManager } from "../../auth";
import { getProviderManager } from "../../providers";
import { providerSupportsToolCalling } from "../../providers/provider-capabilities";
import { getPref, setPref } from "../../../utils/prefs";
import {
  createNoteSummaryContext,
  type NoteSummarySourceItem,
} from "../../chat/note-summary-destination";
import {
  canBookmarkAssistantReply,
  deriveBookmarkTitleForAssistantReply,
  getBookmarkService,
  resolveBookmarkJumpMessageId,
} from "../../bookmarks";
import { canReadAssistantReply } from "../../bookmarks/bookmarkTurnContent";
import type {
  BookmarkReaderDialogHost,
  BookmarkReaderToggleResult,
} from "./BookmarkReaderWindow";
import type { BookmarkRecord } from "../../../types/bookmark";
import {
  closeBookmarkReader,
  openBookmarkReader,
} from "./BookmarkReaderWindow";
import { executeAppendToNote } from "../../chat/pdf-tools";
import { openBookmarkSaveDialog } from "./BookmarkSaveDialog";
import { normalizeSourceItemKeys } from "../../chat/note-source-provenance";
import { isItemContextTransition } from "../../chat/session-fork";
import { isPathInsidePresentationRoot } from "../../presentation";
import type { PresentationLaunchSettings } from "../../presentation/PresentationLaunchSettings";

import { type AttachmentState, type ChatPanelContext } from "./types";
import {
  getCurrentTheme,
  updateCurrentTheme,
  applyThemeToContainer,
  setupThemeListener,
} from "./ChatPanelTheme";
import { createChatContainer } from "./ChatPanelBuilder";
import { unmonitorChatPanelRoot } from "./chatUIFontScale";
import { scheduleChatFrame } from "./scheduleChatFrame";
import { getStreamingRenderInterval } from "./streamingRenderInterval";
import { clearContextWindowUsageRefresh } from "./ContextWindowIndicator";
import {
  activatePanelTabSession,
  createPanelTabObserver,
  isReaderTabType,
  resolveActiveReaderItemID,
  type ReaderLookupTabs,
} from "./PanelTabLifecycle";
import { setupFloatingWindowPin } from "./FloatingWindowPin";
import { reapplyBookmarkManagerPanelTheme } from "./BookmarkManagerPanel";
import { reapplyReadingStatsPanelTheme } from "./ReadingStatsPanel";
import {
  finalizeAgentActivityPanel,
  updateAgentActivityPanel,
} from "./AgentActivityPanel";
import {
  cancelPendingHistoryRender,
  ensureRenderedMessage,
  ensureStreamingTypingIndicator,
  getMessageMarkdownRenderOptions,
  getStreamingContentSelector,
  renderMessages as renderMessageElementsBase,
  scrollChatHistoryToBottom,
  scrollToAndHighlightMessage,
  shouldAutoScrollChatHistory,
  updateChatHistoryScrollBottomButton,
  collapseDockedExecutionPlan,
  isDockedExecutionPlanVisible,
  updateExecutionPlanView,
  updateApprovalView,
  updateUserInputRequestView,
  type ApprovalViewTransitionState,
  type BookmarkMessageAction,
} from "./MessageRenderer";
import { syncConversationNavigator } from "./ConversationNavigator";
import {
  type MarkdownRenderOptions,
  type SourceGroupActionContext,
  formatMarkdownForMessageCopy,
  renderStreamingMarkdownToElement,
} from "./MarkdownRenderer";
import { getDataPath } from "../../../utils/common";
import { markdownToNoteHtml } from "../../../utils/markdownToNoteHtml";
import { showChatPanelToast } from "./ChatPanelToast";
import {
  canSummarizeAssistantReply,
  collectNoteSummarySourceItemKeys,
  hasConversationMessages,
  resolveNoteSummarySourceItem,
} from "./NoteSummaryActions";
import {
  appendPendingQuotedMessage,
  canQuoteAssistantReply,
  createQuotedMessageRef,
} from "../../chat/quoted-messages";
import { createEvidenceMarkdownAction } from "./EvidenceMarkdownAction";
import { normalizeNoteSourceKey } from "./NoteSourceNavigator";
import { sessionTurnQueue } from "./SessionTurnQueue";
import { openSourceTarget, type SourceTarget } from "./SourceNavigator";
import {
  setupEventHandlers,
  updateAttachmentsPreviewDisplay,
  updateUserBarDisplay,
  updatePdfCheckboxVisibilityForItem,
  focusInput,
  setActiveReaderItemFn,
  setTogglePanelModeFn,
  updatePanelModeButtonIcon,
  updateModelSelectorDisplay,
  refreshContextWindowUsageForContainer,
  refreshCheckinDisplay,
  syncSendButtonState,
  syncSessionNavigationState,
  updateConversationNoteSummaryButton,
} from "./ChatPanelEvents";
import { Guide } from "../Guide";
import { ANALYTICS_EVENTS, getAnalyticsService } from "../../analytics";
import { NextQuestionHintController } from "./NextQuestionHintController";
import { UserMessageEditController } from "./UserMessageEditController";
import {
  getFloatingWindowOpenFeatures,
  setupFloatingWindowBoundsPersistence,
} from "./FloatingWindowState";

// Panel display mode: 'sidebar' or 'floating'
export type PanelMode = "sidebar" | "floating";
export type ChatPanelOpenSource =
  | "menu"
  | "toolbar"
  | "reader_selection"
  | "reader_annotation"
  | "library_scope"
  | "ai_summary"
  | "presentation_menu"
  | "presentation_button"
  | "unknown";

const APPROVAL_RESOLVED_ANIMATION_MS = 260;
const APPROVAL_ENTER_ANIMATION_MS = 220;

type PendingApprovalRequest = ToolApprovalState["pendingRequests"][number];

type ApprovalPanelTransitionEntry = ApprovalViewTransitionState & {
  sessionId: string | null;
  timeoutId?: number;
};

const approvalPanelTransitions = new WeakMap<
  HTMLElement,
  ApprovalPanelTransitionEntry
>();

type StreamingTextRenderState = {
  messageId: string;
  pendingContent?: string;
  streamingEl?: HTMLElement;
  history?: HTMLElement;
  cancelFrame?: () => void;
  lastRenderedContent: string;
  lastRenderedEvidence?: ChatMessage["evidence"];
  lastPresentationArtifactSignature: string;
  lastRenderAt: number;
  lastRenderDurationMs: number;
  timeoutId: ReturnType<typeof setTimeout> | null;
};

function getPresentationArtifactSignature(message: ChatMessage): string {
  if (!message.presentationArtifacts?.length) return "";
  return JSON.stringify(
    message.presentationArtifacts.map((artifact) => ({
      toolCallId: artifact.toolCallId,
      localId: artifact.localId,
      path: artifact.path,
      previewPaths: artifact.previewPaths,
      attachmentItemID: artifact.attachmentItemID,
      isDraft: artifact.isDraft,
    })),
  );
}

const streamingTextRenderStates = new WeakMap<
  HTMLElement,
  StreamingTextRenderState
>();
const panelInitializations = new WeakMap<HTMLElement, object>();
let callbackContainer: HTMLElement | null = null;
const quotedMessageNavigationGenerations = new WeakMap<HTMLElement, number>();

function cancelPendingHistoryRenderForContainer(container: HTMLElement): void {
  const chatHistory = container.querySelector(
    "#chat-history",
  ) as HTMLElement | null;
  if (chatHistory) {
    cancelPendingHistoryRender(chatHistory);
  }
}

function cancelPendingStreamingTextRender(container: HTMLElement): void {
  const state = streamingTextRenderStates.get(container);
  if (state && state.timeoutId !== null) {
    clearTimeout(state.timeoutId);
  }
  state?.cancelFrame?.();
  streamingTextRenderStates.delete(container);
}

function renderStreamingTextNow(
  container: HTMLElement,
  manager: ChatManager,
  state: StreamingTextRenderState,
  markdownOptions: MarkdownRenderOptions,
): boolean {
  const { messageId } = state;
  const activeMessage = manager
    .getActiveSession()
    ?.messages.find((message) => message.id === messageId);
  if (
    !container.isConnected ||
    container.ownerDocument.defaultView?.closed ||
    !activeMessage ||
    activeMessage.role !== "assistant" ||
    activeMessage.streamingState !== "in_progress"
  ) {
    return false;
  }

  const content = state.pendingContent ?? activeMessage.content;
  const contentChanged = content !== state.lastRenderedContent;
  const signature = getPresentationArtifactSignature(activeMessage);
  if (
    contentChanged ||
    activeMessage.evidence !== state.lastRenderedEvidence ||
    signature !== state.lastPresentationArtifactSignature
  ) {
    if (!state.streamingEl || !container.contains(state.streamingEl)) {
      state.streamingEl =
        container.querySelector<HTMLElement>(
          getStreamingContentSelector(messageId),
        ) ?? undefined;
    }
    const streamingEl = state.streamingEl;
    if (!streamingEl) return false;

    renderStreamingMarkdownToElement(streamingEl, content, messageId, {
      ...getMessageMarkdownRenderOptions(
        markdownOptions,
        activeMessage.streamingState,
        activeMessage.evidence,
        activeMessage.presentationArtifacts,
      ),
      suppressToolCallCards: true,
    });
    state.lastPresentationArtifactSignature = signature;
    state.lastRenderedContent = content;
    state.lastRenderedEvidence = activeMessage.evidence;
    ensureStreamingTypingIndicator(streamingEl, getCurrentTheme());
    collapseDockedExecutionPlan(container, messageId, content);
  }

  updateAgentActivityPanel(
    container,
    messageId,
    activeMessage.reasoning ?? "",
    content,
    true,
    activeMessage.turnUsage,
    isDockedExecutionPlanVisible(container),
  );
  refreshContextWindowUsageForContainer(container);
  if (contentChanged) {
    if (!state.history || !container.contains(state.history)) {
      state.history =
        container.querySelector<HTMLElement>("#chat-history") ?? undefined;
    }
    const chatHistory = state.history;
    if (chatHistory && shouldAutoScrollChatHistory(chatHistory)) {
      scrollChatHistoryToBottom(chatHistory);
    } else if (chatHistory) {
      updateChatHistoryScrollBottomButton(chatHistory);
    }
  }
  return true;
}

function scheduleStreamingTextRender(
  container: HTMLElement,
  manager: ChatManager,
  messageId: string,
  markdownOptions: MarkdownRenderOptions,
  content?: string,
  immediate = false,
): void {
  let state = streamingTextRenderStates.get(container);
  if (!state || state.messageId !== messageId) {
    cancelPendingStreamingTextRender(container);
    state = {
      messageId,
      lastRenderedContent: "",
      lastPresentationArtifactSignature: "",
      lastRenderAt: 0,
      lastRenderDurationMs: 0,
      timeoutId: null,
    };
    streamingTextRenderStates.set(container, state);
  }

  // Do not hold the first answer behind a pending tool or reasoning paint.
  const paintNow = immediate || (Boolean(content) && !state.pendingContent);
  if (content !== undefined) state.pendingContent = content;
  if ((state.timeoutId !== null || state.cancelFrame) && !paintNow) return;

  const render = () => {
    if (streamingTextRenderStates.get(container) !== state) return;
    state.timeoutId = null;
    state.cancelFrame = undefined;
    const started = Date.now();
    if (!renderStreamingTextNow(container, manager, state, markdownOptions)) {
      streamingTextRenderStates.delete(container);
      return;
    }
    state.lastRenderAt = Date.now();
    state.lastRenderDurationMs = state.lastRenderAt - started;
  };

  const interval = getStreamingRenderInterval(state.lastRenderDurationMs);
  const delay = interval - (Date.now() - state.lastRenderAt);
  if (paintNow || !state.lastRenderAt) {
    if (state.timeoutId !== null) clearTimeout(state.timeoutId);
    state.cancelFrame?.();
    render();
    return;
  }
  const requestPaint = () => {
    state.timeoutId = null;
    if (container.ownerDocument.hidden) render();
    else
      state.cancelFrame = scheduleChatFrame(
        container.ownerDocument.defaultView,
        render,
      );
  };
  if (delay > 0) state.timeoutId = setTimeout(requestPaint, delay);
  else requestPaint();
}

interface ChatMarkdownActionContext {
  getCurrentItem: () => Zotero.Item | null;
  appendError?: (message: string) => void;
  enableSourceActions?: boolean;
}

function getSourceTarget(group: SourceGroupActionContext): SourceTarget | null {
  const type = group.type.trim().toLowerCase();
  if (type === "web") {
    return group.url?.trim() ? { type: "web", url: group.url } : null;
  }

  const key = normalizeNoteSourceKey(group.key);
  if (!key) {
    return null;
  }

  switch (type) {
    case "paper":
    case "item":
      return { type: "item", key, page: group.page };
    case "note":
      return { type: "note", key };
    case "annotation":
      return { type: "annotation", key };
    case "collection":
      return { type: "collection", key };
    default:
      return null;
  }
}

function createChatMarkdownRenderOptions(
  context: ChatMarkdownActionContext,
): MarkdownRenderOptions {
  return {
    isTrustedPresentationPreviewPath,
    presentationArtifactAction: {
      openLabel: getString("chat-presentation-open"),
      draftLabel: getString("chat-presentation-open-draft"),
      onOpen: async (artifact) => {
        let filePath = artifact.path || "";
        if (artifact.attachmentItemID) {
          const attachment = await Zotero.Items.getAsync(
            artifact.attachmentItemID,
          );
          const attachmentPath = await attachment?.getFilePathAsync?.();
          if (attachmentPath) filePath = attachmentPath;
        }
        if (!isTrustedPresentationPath(filePath)) {
          throw new Error("PaperChat rejected an untrusted PPTX path.");
        }
        if (!(await IOUtils.exists(filePath))) {
          throw new Error("The generated PPTX is no longer available.");
        }
        Zotero.launchFile(filePath);
      },
      onError: (error) => {
        ztoolkit.log("[ChatPanel] Failed to open presentation:", error);
        context.appendError?.(
          `${getString("chat-presentation-open-failed")}: ${error.message}`,
        );
      },
    },
    evidenceAction: createEvidenceMarkdownAction({
      onError: (error) => {
        context.appendError?.(
          `${getString("chat-open-source-failed")}: ${error.message}`,
        );
      },
    }),
    sourceGroupAction:
      context.enableSourceActions === false
        ? undefined
        : {
            getTitle: (group) => {
              const type = group.type?.trim().toLowerCase();
              if (type === "paper") {
                return null;
              }
              const target = getSourceTarget(group);
              if (!target) {
                return null;
              }
              return target.type === "note"
                ? getString("chat-open-note")
                : getString("chat-open-source");
            },
            onClick: async (group) => {
              const target = getSourceTarget(group);
              if (!target) {
                throw new Error("This source does not have a valid target.");
              }
              await openSourceTarget(target);
            },
            onError: (error) => {
              ztoolkit.log("[ChatPanel] Failed to open source:", error);
              context.appendError?.(
                `${getString("chat-open-source-failed")}: ${error.message}`,
              );
            },
          },
  };
}

function isTrustedPresentationPath(filePath: string): boolean {
  if (
    !filePath ||
    !PathUtils.isAbsolute(filePath) ||
    !/\.pptx$/i.test(filePath)
  ) {
    return false;
  }
  const roots = [
    getDataPath("presentations"),
    PathUtils.join(Zotero.DataDirectory.dir, "storage"),
  ];
  return roots.some((root) => isPathInsidePresentationRoot(filePath, root));
}

function isTrustedPresentationPreviewPath(filePath: string): boolean {
  return (
    Boolean(filePath) &&
    PathUtils.isAbsolute(filePath) &&
    /\.png$/iu.test(filePath) &&
    isPathInsidePresentationRoot(filePath, getDataPath("presentations"))
  );
}

function getItemByLibraryKey(
  itemKey: string | null | undefined,
  libraryID?: number,
): Zotero.Item | null {
  if (!itemKey) {
    return null;
  }
  const resolvedLibraryID = libraryID ?? Zotero.Libraries?.userLibraryID;
  if (!Number.isSafeInteger(resolvedLibraryID)) {
    return null;
  }
  return (
    (Zotero.Items.getByLibraryAndKey(resolvedLibraryID, itemKey) as
      | Zotero.Item
      | false) || null
  );
}

function getQuoteNavigationItem(
  session: ChatSession | null | undefined,
  currentItem: Zotero.Item | null,
): Zotero.Item | null {
  return (
    getItemByLibraryKey(
      session?.lastActiveItemKey,
      session?.lastActiveItemLibraryID,
    ) ||
    currentItem ||
    getActiveReaderItem()
  );
}

interface ChatMessageRenderCallbacks {
  retryableErrorMessageId?: string;
  onRetry?: () => void | Promise<void>;
  onRetryError?: (error: Error) => void;
  onReroll?: () => void | Promise<void>;
  onRerollError?: (error: Error) => void;
  onFork?: (assistantMessageId: string) => void | Promise<void>;
  onForkError?: (error: Error) => void;
  onDeleteTurn?: (assistantMessageId: string) => void | Promise<void>;
  onDeleteTurnError?: (error: Error) => void;
  onQuoteReply?: (assistantMessageId: string) => void;
  onNavigateToQuotedMessage?: (quote: QuotedMessageRef) => void | Promise<void>;
  onSummarizeReply?: (
    assistantMessageId: string,
  ) => string | void | Promise<string | void>;
  onSummarizeReplyError?: (error: Error) => void;
  onBookmarkMessage?: BookmarkMessageAction;
  onBookmarkMessageError?: (error: Error) => void;
  onOpenMessageReader?: (assistantMessageId: string) => void | Promise<void>;
  onResumePresentation?: (
    assistantMessageId: string,
  ) => void | boolean | Promise<void | boolean>;
  onResumePresentationError?: (error: Error) => void;
  onCancelPresentation?: (
    assistantMessageId: string,
  ) => void | boolean | Promise<void | boolean>;
  onCancelPresentationError?: (error: Error) => void;
  onMarkdownError?: (message: string) => void;
  onRenderComplete?: () => void;
  onEditUserMessage?: (userMessageId: string) => void;
  editingUserMessageId?: string | null;
}

function buildUserMessageEditRenderCallbacks(
  context: ChatPanelContext,
  messages: ChatMessage[],
): Pick<
  ChatMessageRenderCallbacks,
  "onEditUserMessage" | "editingUserMessageId"
> {
  const editController = UserMessageEditController.attach(context);
  return {
    editingUserMessageId: editController.getEditingUserMessageId(),
    onEditUserMessage: (userMessageId) => {
      const message = messages.find((entry) => entry.id === userMessageId);
      if (message) {
        editController.beginEdit(message);
      }
    },
  };
}

function renderMessageElementsWithMarkdownActions(
  chatHistory: HTMLElement,
  emptyState: HTMLElement | null,
  messages: ChatMessage[],
  getNavigationItem: () => Zotero.Item | null,
  callbacks: ChatMessageRenderCallbacks = {},
): void {
  const markdown = createChatMarkdownRenderOptions({
    getCurrentItem: getNavigationItem,
    appendError: callbacks.onMarkdownError,
  });
  if (callbacks.onResumePresentation) {
    markdown.presentationResumeAction = {
      label: getString("chat-presentation-progress-resume"),
      busyLabel: getString("chat-presentation-progress-resuming"),
      onResume: () => callbacks.onResumePresentation?.(""),
      onError: callbacks.onResumePresentationError,
    };
  }
  if (callbacks.onCancelPresentation) {
    markdown.presentationCancelAction = {
      label: getString("chat-presentation-progress-cancel"),
      busyLabel: getString("chat-presentation-progress-cancelling"),
      onCancel: () => callbacks.onCancelPresentation?.(""),
      onError: callbacks.onCancelPresentationError,
    };
  }
  renderMessageElementsBase(
    chatHistory,
    emptyState,
    messages,
    getCurrentTheme(),
    callbacks.retryableErrorMessageId,
    callbacks.onReroll,
    callbacks.onRerollError,
    {
      markdown,
      onResumePresentation: callbacks.onResumePresentation,
      onResumePresentationError: callbacks.onResumePresentationError,
      onCancelPresentation: callbacks.onCancelPresentation,
      onCancelPresentationError: callbacks.onCancelPresentationError,
      onRetry: callbacks.onRetry,
      onRetryError: callbacks.onRetryError,
      onFork: callbacks.onFork,
      onForkError: callbacks.onForkError,
      onDeleteTurn: callbacks.onDeleteTurn,
      onDeleteTurnError: callbacks.onDeleteTurnError,
      onQuoteReply: callbacks.onQuoteReply,
      onNavigateToQuotedMessage: callbacks.onNavigateToQuotedMessage,
      onSummarizeReply: callbacks.onSummarizeReply,
      onSummarizeReplyError: callbacks.onSummarizeReplyError,
      onBookmarkMessage: callbacks.onBookmarkMessage,
      onBookmarkMessageError: callbacks.onBookmarkMessageError,
      onOpenMessageReader: callbacks.onOpenMessageReader,
      onEditUserMessage: callbacks.onEditUserMessage,
      editingUserMessageId: callbacks.editingUserMessageId,
      onRenderComplete: callbacks.onRenderComplete,
    },
  );
}

async function sendNoteSummaryPrompt(
  context: ChatPanelContext,
  session: ChatSession,
  prompt: string,
  modelRequestContent?: string,
  sourceItemKeys: readonly string[] = [],
): Promise<void> {
  if (context.chatManager.getActiveSession() !== session) {
    throw new Error(getString("chat-note-summary-unavailable"));
  }
  if (!providerSupportsToolCalling(getProviderManager().getActiveProvider())) {
    throw new Error(getString("chat-note-summary-tools-unavailable"));
  }
  const item = getQuoteNavigationItem(session, context.getCurrentItem());
  const normalizedSourceItemKeys = normalizeSourceItemKeys(sourceItemKeys);
  const sourceItems: NoteSummarySourceItem[] = normalizedSourceItemKeys.flatMap(
    (itemKey) => {
      const sourceItem = resolveNoteSummarySourceItem(
        itemKey,
        (key) => getItemByLibraryKey(key),
        (id) => (Zotero.Items.get(id) as Zotero.Item | false) || null,
      );
      return sourceItem ? [sourceItem] : [];
    },
  );
  const noteSummaryContext = createNoteSummaryContext(sourceItems);
  await context.chatManager.sendMessage(prompt, {
    item,
    attachPdf: false,
    targetSession: session,
    requireTargetSessionActive: true,
    allowedToolNames:
      noteSummaryContext.sourceItems.length > 1
        ? ["request_user_input", "create_note"]
        : ["create_note"],
    modelRequestContent,
    trustedSourceItemKeys: normalizedSourceItemKeys,
    noteSummaryContext,
  });
}

async function summarizeConversationToNote(
  context: ChatPanelContext,
): Promise<void> {
  const session = context.chatManager.getActiveSession();
  if (!session || !hasConversationMessages(session.messages)) {
    throw new Error(getString("chat-note-summary-unavailable"));
  }
  await sendNoteSummaryPrompt(
    context,
    session,
    getString("chat-summarize-conversation-note-prompt"),
    undefined,
    collectNoteSummarySourceItemKeys(session.messages),
  );
}

function resolveItemKeyForReplyNote(
  session: ChatSession,
  message: ChatMessage,
  navigationItem: Zotero.Item | null,
): string | null {
  const candidateKeys = [
    ...collectNoteSummarySourceItemKeys([message]),
    session.lastActiveItemKey,
    navigationItem?.key,
  ].filter((key): key is string => Boolean(key));

  for (const key of candidateKeys) {
    const resolved = resolveNoteSummarySourceItem(
      key,
      (itemKey) =>
        getItemByLibraryKey(itemKey, session.lastActiveItemLibraryID),
      (id) => Zotero.Items.get(id),
    );
    if (resolved) {
      return resolved.itemKey;
    }
  }

  return null;
}

function getItemTitleByKey(itemKey: string): string {
  const item = getItemByLibraryKey(itemKey);
  return item?.getDisplayTitle?.() || itemKey;
}

function appendChatStatusMessage(
  container: HTMLElement | null,
  message: string,
  kind: "error" | "success",
): void {
  showChatPanelToast(container, message, kind);
}

function handleNoteToolCompleted(
  context: ChatPanelContext,
  event: AgentRuntimeToolCompletedEvent,
): void {
  if (
    event.status !== "completed" ||
    event.resultPreview.startsWith("Error:")
  ) {
    return;
  }

  if (event.toolName === "create_note") {
    let itemKey: string | null = null;
    try {
      const args = JSON.parse(event.args) as { itemKey?: string };
      itemKey = args.itemKey ?? context.getCurrentItem()?.key ?? null;
    } catch {
      itemKey = context.getCurrentItem()?.key ?? null;
    }
    if (!itemKey) {
      return;
    }
    context.appendSuccess(
      getString("chat-create-item-note-success", {
        args: { title: getItemTitleByKey(itemKey) },
      }),
    );
    return;
  }

  if (event.toolName === "append_to_note") {
    if (!/Created new note:\s*yes/i.test(event.resultPreview)) {
      return;
    }
    const match = event.resultPreview.match(/under item "([^"]+)"/);
    const itemKey = match?.[1] ?? context.getCurrentItem()?.key ?? null;
    if (!itemKey) {
      return;
    }
    context.appendSuccess(
      getString("chat-create-item-note-success", {
        args: { title: getItemTitleByKey(itemKey) },
      }),
    );
  }
}

async function copyReplyToItemNote(
  context: ChatPanelContext,
  assistantMessageId: string,
): Promise<string> {
  const session = context.chatManager.getActiveSession();
  const message = session?.messages.find(
    (candidate) => candidate.id === assistantMessageId,
  );
  if (!session || !message || !canSummarizeAssistantReply(message)) {
    throw new Error(getString("chat-note-summary-unavailable"));
  }

  const itemKey = resolveItemKeyForReplyNote(
    session,
    message,
    getQuoteNavigationItem(session, context.getCurrentItem()),
  );
  if (!itemKey) {
    throw new Error(getString("chat-copy-reply-note-no-item"));
  }

  const content =
    formatMarkdownForMessageCopy(message.content, {
      evidenceRecords: message.evidence,
    }) || message.content;

  const result = await executeAppendToNote(
    { content: markdownToNoteHtml(content), itemKey, format: "html" },
    itemKey,
  );
  if (result.startsWith("Error:")) {
    throw new Error(result.replace(/^Error:\s*/, ""));
  }

  return getString("chat-copy-reply-note-success", {
    args: { title: getItemTitleByKey(itemKey) },
  });
}

async function saveBookmarkFromMessage(
  context: ChatPanelContext,
  assistantMessageId: string,
  onDialogPresent?: () => void,
): Promise<string> {
  const session = context.chatManager.getActiveSession();
  const message = session?.messages.find(
    (candidate) => candidate.id === assistantMessageId,
  );
  if (!session || !message || !canBookmarkAssistantReply(message)) {
    throw new Error(getString("chat-bookmark-unavailable"));
  }

  const content =
    formatMarkdownForMessageCopy(message.content, {
      evidenceRecords: message.evidence,
    }) || message.content;
  const navigationItem = getQuoteNavigationItem(
    session,
    context.getCurrentItem(),
  );
  const result = await openBookmarkSaveDialog(
    context.container.ownerDocument!,
    context.getTheme(),
    {
      defaultTitle: deriveBookmarkTitleForAssistantReply(
        session.messages,
        message.id,
        content,
      ),
      content,
      sessionId: session.id,
      messageId: message.id,
      itemKey: navigationItem?.key ?? session.lastActiveItemKey ?? null,
      itemLibraryId:
        navigationItem?.libraryID ?? session.lastActiveItemLibraryID ?? null,
    },
    { onPresent: onDialogPresent },
  );
  if (!result) {
    return "";
  }
  return getString("chat-bookmark-saved", { args: { title: result.title } });
}

async function toggleReaderBookmark(
  context: ChatPanelContext,
  record: BookmarkRecord,
  readerHost?: BookmarkReaderDialogHost,
): Promise<BookmarkReaderToggleResult> {
  if (!record.sessionId || !record.messageId) {
    throw new Error(getString("chat-bookmark-unavailable"));
  }

  const service = getBookmarkService();
  const existing = await service.findBookmarkByMessage(
    record.sessionId,
    record.messageId,
  );
  if (existing) {
    await service.deleteBookmark(existing.id);
    return { status: "removed" };
  }

  const session = await context.chatManager.getSessionById(record.sessionId);
  const message = session?.messages.find(
    (candidate) => candidate.id === record.messageId,
  );
  let saveContent = record.content;
  if (message?.role === "assistant") {
    saveContent =
      formatMarkdownForMessageCopy(message.content, {
        evidenceRecords: message.evidence,
      }) || message.content;
  }

  const navigationItem = session
    ? getQuoteNavigationItem(session, context.getCurrentItem())
    : null;
  const dialogDoc = readerHost?.document ?? context.container.ownerDocument!;
  const dialogTheme = readerHost?.theme ?? context.getTheme();
  readerHost?.present?.();
  const dialogResult = await openBookmarkSaveDialog(
    dialogDoc,
    dialogTheme,
    {
      defaultTitle: deriveBookmarkTitleForAssistantReply(
        session?.messages ?? [],
        record.messageId,
        saveContent,
      ),
      content: saveContent,
      sessionId: record.sessionId,
      messageId: record.messageId,
      itemKey:
        record.itemKey ??
        navigationItem?.key ??
        session?.lastActiveItemKey ??
        null,
      itemLibraryId: record.itemKey
        ? (record.itemLibraryId ?? record.libraryId)
        : (navigationItem?.libraryID ??
          session?.lastActiveItemLibraryID ??
          null),
    },
    { onPresent: () => readerHost?.present?.() },
  );
  if (!dialogResult) {
    return { status: "cancelled" };
  }

  const saved = await service.findBookmarkByMessage(
    record.sessionId,
    record.messageId,
  );
  if (!saved) {
    throw new Error(getString("chat-bookmark-save-failed"));
  }
  return { status: "saved", bookmark: saved };
}

function buildApprovalActionsForContainer(
  manager: ChatManager,
  container: HTMLElement,
): {
  onResolveApproval: (
    requestId: string,
    resolution: ToolApprovalResolution,
  ) => void;
} {
  return {
    onResolveApproval: (requestId, resolution) => {
      const currentRequest = getPendingApprovalRequestSnapshot(
        container,
        manager,
        requestId,
      );
      const decision = manager.resolveToolApprovalRequest(
        requestId,
        resolution,
      );
      if (decision && currentRequest) {
        startApprovalTransition(
          container,
          manager,
          currentRequest,
          resolution,
          requestId,
        );
        continueApprovalTransition(container, manager, requestId);
      }
    },
  };
}

function buildUserInputActionsForContainer(manager: ChatManager): {
  onResolveUserInput: (
    requestId: string,
    response: RequestUserInputResponse,
  ) => void;
} {
  return {
    onResolveUserInput: (requestId, response) => {
      manager.resolveUserInputRequest(requestId, response);
    },
  };
}

function updateExecutionInsetsForContainer(
  container: HTMLElement,
  manager: ChatManager,
  executionPlan?: ExecutionPlan,
): void {
  const theme = getCurrentTheme();
  const activeSession = manager.getActiveSession();
  const activeSessionId = activeSession?.id || null;
  const toolApprovalState = activeSession?.toolApprovalState;
  const userInputRequestState = activeSession?.userInputRequestState;
  const approvalActions = buildApprovalActionsForContainer(manager, container);
  const userInputActions = buildUserInputActionsForContainer(manager);
  const planPanel = container.querySelector(
    "#chat-execution-plan-panel",
  ) as HTMLElement | null;
  const approvalPanel = container.querySelector(
    "#chat-execution-approval-panel",
  ) as HTMLElement | null;
  const transitionState = approvalPanel
    ? approvalPanelTransitions.get(approvalPanel)
    : undefined;

  if (
    approvalPanel &&
    transitionState &&
    transitionState.sessionId !== activeSessionId
  ) {
    clearApprovalTransition(approvalPanel);
  }

  if (planPanel) {
    updateExecutionPlanView(planPanel, theme, executionPlan, toolApprovalState);
  }
  if (approvalPanel) {
    if (toolApprovalState?.pendingRequests.length || transitionState) {
      updateApprovalView(
        approvalPanel,
        theme,
        executionPlan,
        toolApprovalState,
        approvalActions,
        approvalPanelTransitions.get(approvalPanel),
      );
    } else {
      updateUserInputRequestView(
        approvalPanel,
        theme,
        userInputRequestState,
        userInputActions,
      );
    }
  }
}

function getPendingApprovalRequestSnapshot(
  container: HTMLElement,
  manager: ChatManager,
  requestId: string,
): PendingApprovalRequest | undefined {
  const session = manager.getActiveSession();
  if (!session?.toolApprovalState?.pendingRequests.length) {
    return undefined;
  }

  const request = session.toolApprovalState.pendingRequests.find(
    (entry) => entry.id === requestId,
  );
  if (!request) {
    return undefined;
  }

  return clonePendingApprovalRequest(request, container.ownerDocument);
}

function clonePendingApprovalRequest(
  request: PendingApprovalRequest,
  doc: Document,
): PendingApprovalRequest {
  return (
    structuredCloneIfAvailable(request, doc.defaultView) || {
      ...request,
      descriptor: { ...request.descriptor },
      request: {
        ...request.request,
        toolCall: {
          ...request.request.toolCall,
          function: { ...request.request.toolCall.function },
        },
        args: { ...request.request.args },
      },
    }
  );
}

function structuredCloneIfAvailable<T>(
  value: T,
  view?: Window | null,
): T | null {
  const clone = view?.structuredClone || globalThis.structuredClone;
  if (typeof clone !== "function") {
    return null;
  }
  try {
    return clone(value);
  } catch {
    return null;
  }
}

function getApprovalPanel(container: HTMLElement): HTMLElement | null {
  return container.querySelector(
    "#chat-execution-approval-panel",
  ) as HTMLElement | null;
}

function clearApprovalTransition(panel: HTMLElement | null): void {
  if (!panel) {
    return;
  }

  const existing = approvalPanelTransitions.get(panel);
  if (typeof existing?.timeoutId === "number") {
    const view = panel.ownerDocument?.defaultView;
    (view || window).clearTimeout(existing.timeoutId);
  }
  approvalPanelTransitions.delete(panel);
}

function rerenderApprovalPanel(
  container: HTMLElement,
  manager: ChatManager,
): void {
  updateExecutionInsetsForContainer(
    container,
    manager,
    manager.getActiveSession()?.executionPlan,
  );
}

function startApprovalTransition(
  container: HTMLElement,
  manager: ChatManager,
  request: PendingApprovalRequest,
  resolution: ToolApprovalResolution,
  requestId: string,
): void {
  const panel = getApprovalPanel(container);
  if (!panel || request.id !== requestId) {
    return;
  }

  clearApprovalTransition(panel);
  approvalPanelTransitions.set(panel, {
    phase: "resolved",
    request,
    resolution,
    sessionId: manager.getActiveSession()?.id || null,
    nextPendingCount: 0,
  });
  rerenderApprovalPanel(container, manager);
}

function continueApprovalTransition(
  container: HTMLElement,
  manager: ChatManager,
  requestId: string,
): void {
  const panel = getApprovalPanel(container);
  const state = panel ? approvalPanelTransitions.get(panel) : undefined;
  if (!panel || !state || state.request.id !== requestId) {
    return;
  }

  const nextPendingCount =
    manager.getActiveSession()?.toolApprovalState?.pendingRequests.length || 0;
  const view = panel.ownerDocument?.defaultView || window;

  const timeoutId = view.setTimeout(() => {
    const current = approvalPanelTransitions.get(panel);
    if (!current || current.request.id !== requestId) {
      return;
    }

    if (nextPendingCount > 0) {
      approvalPanelTransitions.set(panel, {
        ...current,
        phase: "entering",
        nextPendingCount,
      });
      rerenderApprovalPanel(container, manager);

      const settleTimeoutId = view.setTimeout(() => {
        const latest = approvalPanelTransitions.get(panel);
        if (!latest || latest.request.id !== requestId) {
          return;
        }
        clearApprovalTransition(panel);
        rerenderApprovalPanel(container, manager);
      }, APPROVAL_ENTER_ANIMATION_MS);

      approvalPanelTransitions.set(panel, {
        ...(approvalPanelTransitions.get(panel) || current),
        timeoutId: settleTimeoutId,
      });
      return;
    }

    clearApprovalTransition(panel);
    rerenderApprovalPanel(container, manager);
  }, APPROVAL_RESOLVED_ANIMATION_MS);

  approvalPanelTransitions.set(panel, {
    ...state,
    nextPendingCount,
    timeoutId,
  });
}

let floatingWindowBoundsCleanup: (() => void) | null = null;

// Initialize the events module with the getActiveReaderItem function reference
// This is done immediately to avoid issues with early calls
let eventsInitialized = false;

/**
 * Get current active Zotero item from reader
 */
export function getActiveReaderItem(): Zotero.Item | null {
  const mainWindow = Zotero.getMainWindow() as Window & {
    Zotero_Tabs?: ReaderLookupTabs;
  };
  const tabs = mainWindow.Zotero_Tabs;
  if (!tabs) return null;

  const itemID = resolveActiveReaderItemID(tabs, (tabID) =>
    Zotero.Reader.getByTabID(tabID),
  );
  if (itemID === null) return null;
  return (Zotero.Items.get(itemID) as Zotero.Item | false) || null;
}

// Singleton state
let chatManager: ChatManager | null = null;
let chatContainer: HTMLElement | null = null;
let resizeHandler: (() => void) | null = null;
let sidebarObserver: MutationObserver | null = null;
let tabNotifierID: string | null = null;
let globalTabNotifierID: string | null = null; // Persistent notifier for sidebar sync
let sidebarSizeTimer: number | null = null;
let contentInitialized = false;
let moduleCurrentItem: Zotero.Item | null = null;
let pendingPanelItem: Zotero.Item | null = null;
let pendingPanelReadyAction: (() => void | Promise<void>) | null = null;
let themeCleanup: (() => void) | null = null;

// Panel mode state
let currentPanelMode: PanelMode = "sidebar";

// Floating window reference
let floatingWindow: Window | null = null;
let floatingContainer: HTMLElement | null = null;
let floatingContentInitialized = false;
let floatingTabNotifierID: string | null = null;
let panelVisibleSince: number | null = null;
let panelOpenSource: ChatPanelOpenSource = "unknown";
let pendingLibraryContext = false;
let pendingScopedContext = false;
let suppressFloatingUnloadTracking = false;
const eventHandlerDisposers = new WeakMap<HTMLElement, () => void>();
const readyPanelContainers = new WeakSet<HTMLElement>();
const TAB_CHAT_REFRESH_DEBOUNCE_MS = 300;
const READER_READY_SYNC_DELAYS_MS = [150, 450, 1000] as const;
const tabChatRefreshTimers = new WeakMap<HTMLElement, number>();
const readerReadySyncTimers = new WeakMap<HTMLElement, number>();
const tabChatRefreshInFlight = new WeakMap<HTMLElement, Promise<void>>();
const tabChatRefreshRequested = new WeakSet<HTMLElement>();
const lastContextTabID = new WeakMap<HTMLElement, string>();
const lastTabChatRenderKey = new WeakMap<HTMLElement, string>();

function clearReaderReadySync(container: HTMLElement): void {
  const timerId = readerReadySyncTimers.get(container);
  if (timerId !== undefined) {
    const win = container.ownerDocument?.defaultView ?? Zotero.getMainWindow();
    win?.clearTimeout(timerId);
    readerReadySyncTimers.delete(container);
  }
}

function scheduleReaderReadySync(
  container: HTMLElement,
  expectedTabID: string,
  attempt = 0,
): void {
  clearReaderReadySync(container);
  const mainWindow = Zotero.getMainWindow() as Window & {
    Zotero_Tabs?: ReaderLookupTabs;
  };
  const tabs = mainWindow.Zotero_Tabs;
  if (!tabs || tabs.selectedID !== expectedTabID) {
    return;
  }
  const selectedType =
    tabs._getTab?.(expectedTabID)?.tab?.type ?? tabs.selectedType;
  if (!isReaderTabType(selectedType)) {
    return;
  }

  const reader = Zotero.Reader.getByTabID(expectedTabID) as
    | ({ _initPromise?: Promise<unknown> } & _ZoteroTypes.ReaderInstance)
    | undefined;
  if (attempt === 0 && reader?._initPromise) {
    void reader._initPromise
      .then(() => {
        if (
          !container.isConnected ||
          container.ownerDocument.defaultView?.closed
        ) {
          return;
        }
        if (Zotero.getMainWindow().Zotero_Tabs?.selectedID !== expectedTabID) {
          return;
        }
        if (!moduleCurrentItem && getActiveReaderItem()) {
          void refreshChatForContainer(container);
        }
      })
      .catch(() => undefined);
  }

  if (attempt >= READER_READY_SYNC_DELAYS_MS.length) {
    return;
  }
  const win = container.ownerDocument?.defaultView ?? mainWindow;
  const timerId = win.setTimeout(() => {
    readerReadySyncTimers.delete(container);
    if (!container.isConnected || container.ownerDocument.defaultView?.closed) {
      return;
    }
    if (Zotero.getMainWindow().Zotero_Tabs?.selectedID !== expectedTabID) {
      return;
    }
    if (moduleCurrentItem) {
      return;
    }
    if (getActiveReaderItem()) {
      void refreshChatForContainer(container);
      return;
    }
    scheduleReaderReadySync(container, expectedTabID, attempt + 1);
  }, READER_READY_SYNC_DELAYS_MS[attempt]);
  readerReadySyncTimers.set(container, timerId);
}

function buildTabChatRenderKey(
  session: ChatSession | null,
  item: Zotero.Item | null,
): string {
  if (!session) {
    const itemPart = item ? `${item.libraryID}:${item.key}` : "none";
    return `empty:${itemPart}`;
  }
  const last = session.messages[session.messages.length - 1];
  const itemPart = item ? `${item.libraryID}:${item.key}` : "none";
  return [
    itemPart,
    session.id,
    String(session.messages.length),
    last?.id ?? "",
    String(last?.timestamp ?? 0),
    last?.streamingState ?? "",
    String(last?.content?.length ?? 0),
  ].join("|");
}

function rememberTabChatRenderKey(
  container: HTMLElement,
  session: ChatSession | null,
  item: Zotero.Item | null,
): void {
  lastTabChatRenderKey.set(container, buildTabChatRenderKey(session, item));
}

function shouldSkipTabChatRefresh(
  container: HTMLElement,
  session: ChatSession | null,
  item: Zotero.Item | null,
): boolean {
  const nextKey = buildTabChatRenderKey(session, item);
  return lastTabChatRenderKey.get(container) === nextKey;
}

function scheduleTabChatRefresh(container: HTMLElement): void {
  tabChatRefreshRequested.add(container);
  const win = container.ownerDocument?.defaultView ?? Zotero.getMainWindow();
  if (!win) {
    void refreshChatForContainer(container);
    return;
  }
  const existing = tabChatRefreshTimers.get(container);
  if (existing !== undefined) {
    win.clearTimeout(existing);
  }
  const timerId = win.setTimeout(() => {
    tabChatRefreshTimers.delete(container);
    void refreshChatForContainer(container);
  }, TAB_CHAT_REFRESH_DEBOUNCE_MS);
  tabChatRefreshTimers.set(container, timerId);
}

function removeStaleSidebarContainers(doc: Document): void {
  const containers = Array.from(
    doc.querySelectorAll(`#${config.addonRef}-chat-container`),
  ) as HTMLElement[];
  for (const container of containers) {
    if (container !== chatContainer) {
      cleanupPanelIntegrations(container);
      container.remove();
    }
  }
}

// Attachment state
let pendingImages: ImageAttachment[] = [];
let pendingFiles: FileAttachment[] = [];
let pendingSelectedText: string | null = null;
let pendingQuotedMessages: QuotedMessageRef[] = [];

/**
 * Get current panel mode
 */
export function getPanelMode(): PanelMode {
  return currentPanelMode;
}

/**
 * Set panel mode and update display
 */
export function setPanelMode(mode: PanelMode): void {
  if (currentPanelMode === mode) return;

  const wasShown = isPanelShown();
  const previousMode = currentPanelMode;

  currentPanelMode = mode;
  setPref("panelMode", mode);

  if (wasShown) {
    // Close the previous mode's panel
    if (previousMode === "sidebar") {
      hideSidebarPanel();
    } else {
      closeFloatingWindow();
    }

    // Open the new mode's panel
    if (mode === "sidebar") {
      showSidebarPanel();
    } else {
      openFloatingWindow();
    }
  }

  ztoolkit.log(`Panel mode changed to: ${mode}`);
}

/**
 * Toggle panel mode between sidebar and floating
 */
export function togglePanelMode(): void {
  const newMode = currentPanelMode === "sidebar" ? "floating" : "sidebar";
  setPanelMode(newMode);
}

/**
 * Load panel mode from preferences
 */
function loadPanelMode(): void {
  const savedMode = getPref("panelMode") as PanelMode | undefined;
  if (savedMode === "sidebar" || savedMode === "floating") {
    currentPanelMode = savedMode;
  }
}

/**
 * Initialize the events module with function references
 */
function initializeEventsModule(): void {
  if (!eventsInitialized) {
    setActiveReaderItemFn(getActiveReaderItem);
    setTogglePanelModeFn(togglePanelMode);
    eventsInitialized = true;
  }
}

/**
 * Get or create the ChatManager instance
 */
export function getChatManager(): ChatManager {
  if (!chatManager) {
    chatManager = new ChatManager();
  }
  initializeEventsModule();
  return chatManager;
}

/** Stop background search work without creating a ChatManager during shutdown. */
export async function stopChatSearchBackfillForShutdown(): Promise<void> {
  await stopExistingSearchBackfillForShutdown(chatManager);
}

function queryLibraryPaneElement(
  mainWindow: Window,
  selector: string,
): HTMLElement | null {
  const pane =
    (
      mainWindow as Window & {
        ZoteroPane?: { libraryView?: ParentNode | null };
      }
    ).ZoteroPane ??
    (Zotero.getActiveZoteroPane?.() as
      | { libraryView?: ParentNode | null }
      | undefined);
  const libraryView = pane?.libraryView;
  return (
    (libraryView?.querySelector(selector) as HTMLElement | null) ??
    (mainWindow.document.querySelector(selector) as HTMLElement | null)
  );
}

/**
 * Get the current sidebar element based on active tab
 * Tab types: 'library', 'reader', 'note'
 * - reader and note tabs use #zotero-context-pane
 * - library tab uses #zotero-item-pane (scoped to active <library-view> in Zotero 11)
 */
function getSidebar(): HTMLElement | null {
  const mainWindow = Zotero.getMainWindow() as Window & {
    Zotero_Tabs?: { selectedType: string };
  };
  const currentTab = mainWindow.Zotero_Tabs?.selectedType;
  // Both 'reader' and 'note' tabs use context pane
  const useContextPane = currentTab === "reader" || currentTab === "note";
  if (useContextPane) {
    return mainWindow.document.querySelector(
      "#zotero-context-pane",
    ) as HTMLElement | null;
  }
  return queryLibraryPaneElement(mainWindow, "#zotero-item-pane");
}

/**
 * Get the splitter element
 * Tab types: 'library', 'reader', 'note'
 * - reader and note tabs use #zotero-context-splitter
 * - library tab uses #zotero-items-splitter (scoped to active <library-view> in Zotero 11)
 */
function getSplitter(): HTMLElement | null {
  const mainWindow = Zotero.getMainWindow() as Window & {
    Zotero_Tabs?: { selectedType: string };
  };
  const currentTab = mainWindow.Zotero_Tabs?.selectedType;
  // Both 'reader' and 'note' tabs use context splitter
  const useContextSplitter = currentTab === "reader" || currentTab === "note";
  if (useContextSplitter) {
    return mainWindow.document.querySelector(
      "#zotero-context-splitter",
    ) as HTMLElement | null;
  }
  return queryLibraryPaneElement(mainWindow, "#zotero-items-splitter");
}

/**
 * Expand the sidebar (set collapsed to false)
 */
function expandSidebar(): void {
  const sidebar = getSidebar();
  if (sidebar?.getAttribute("collapsed") === "true") {
    sidebar.setAttribute("collapsed", "false");
    const splitter = getSplitter();
    if (splitter) {
      splitter.setAttribute("state", "");
    }
  }
}

/**
 * Collapse the sidebar (set collapsed to true)
 */
function collapseSidebar(): void {
  const sidebar = getSidebar();
  if (sidebar && sidebar.getAttribute("collapsed") !== "true") {
    sidebar.setAttribute("collapsed", "true");
    const splitter = getSplitter();
    if (splitter) {
      splitter.setAttribute("state", "collapsed");
    }
  }
}

/**
 * Update sidebar container position
 */
function updateSidebarContainerPosition(): void {
  expandSidebar();
  syncSidebarContainerPosition();
}

function syncSidebarContainerPosition(): void {
  if (!chatContainer) return;

  const sidebar = getSidebar();
  if (!sidebar) return;

  const dragBar = chatContainer.querySelector("#chat-drag-bar") as HTMLElement;
  if (dragBar) {
    dragBar.style.display = "none";
  }

  const win = Zotero.getMainWindow();
  win.requestAnimationFrame(() => {
    if (!chatContainer || !sidebar) return;

    const rect = sidebar.getBoundingClientRect();
    chatContainer.style.width = `${rect.width}px`;
    chatContainer.style.height = `${rect.height}px`;
    chatContainer.style.left = `${rect.x}px`;
    chatContainer.style.top = `${rect.y}px`;
    chatContainer.style.right = "auto";
    chatContainer.style.bottom = "auto";
    chatContainer.style.borderRadius = "0";
    chatContainer.style.boxShadow = "none";
    chatContainer.style.border = "none";
    chatContainer.style.borderLeft = "1px solid var(--fill-quinary)";
  });
}

function clearSidebarSizeTimer(): void {
  if (sidebarSizeTimer === null) {
    return;
  }
  Zotero.getMainWindow()?.clearTimeout(sidebarSizeTimer);
  sidebarSizeTimer = null;
}

function scheduleSidebarSizeSync(): void {
  const win = Zotero.getMainWindow();
  if (!win) {
    syncSidebarContainerPosition();
    return;
  }
  if (sidebarSizeTimer !== null) {
    win.clearTimeout(sidebarSizeTimer);
  }
  sidebarSizeTimer = win.setTimeout(() => {
    sidebarSizeTimer = null;
    if (currentPanelMode === "sidebar") {
      syncSidebarContainerPosition();
    }
  }, 80);
}

/**
 * Update container size based on current panel mode
 */
function updateContainerSize(): void {
  if (currentPanelMode === "sidebar") {
    updateSidebarContainerPosition();
  }
}

/**
 * Open floating window
 */
function openFloatingWindow(): boolean {
  // Close existing floating window if any
  if (floatingWindow && !floatingWindow.closed) {
    floatingWindow.focus();
    if (floatingContainer) void refreshChatForContainer(floatingContainer);
    return true;
  }

  // Reset state before opening new window
  floatingWindow = null;
  floatingContainer = null;
  floatingContentInitialized = false;

  const mainWindow = Zotero.getMainWindow();

  // Open new window using openDialog for better control
  floatingWindow = (
    mainWindow as Window & { openDialog: (...args: unknown[]) => Window }
  ).openDialog(
    `chrome://${config.addonRef}/content/chatWindow.xhtml`,
    "paperchat-chat-window",
    getFloatingWindowOpenFeatures(mainWindow),
  );

  if (!floatingWindow) {
    ztoolkit.log("Failed to open floating window");
    return false;
  }

  const openedWindow = floatingWindow;
  // Register unload before load: closing a still-loading window needs cleanup too.
  openedWindow.addEventListener("unload", (event) => {
    if (floatingWindow !== openedWindow) return;
    // Gecko first unloads its initial about:blank document on navigation.
    // Only the chat document's unload is a panel close.
    if (
      (event.target as Document | null)?.documentURI !==
        `chrome://${config.addonRef}/content/chatWindow.xhtml` &&
      !openedWindow.closed
    )
      return;
    floatingWindowBoundsCleanup?.();
    floatingWindowBoundsCleanup = null;
    if (!suppressFloatingUnloadTracking) trackChatPanelClosed();
    suppressFloatingUnloadTracking = false;
    cleanupFloatingPanelIntegrations();
    floatingWindow = null;
    floatingContainer = null;
    floatingContentInitialized = false;
    pendingPanelReadyAction = null;
    updateToolbarButtonState(false);
  });

  // Wait for window to load, then initialize content
  openedWindow.addEventListener(
    "load",
    () => {
      if (floatingWindow !== openedWindow) return;
      ztoolkit.log("Floating window load event fired");
      if (floatingWindow) {
        floatingWindowBoundsCleanup =
          setupFloatingWindowBoundsPersistence(floatingWindow);
      }
      initializeFloatingWindowContent();
    },
    { once: true },
  );

  ztoolkit.log("Floating window opened");
  return true;
}

/**
 * Initialize floating window content
 */
function initializeFloatingWindowContent(): void {
  if (!floatingWindow || floatingContentInitialized) {
    return;
  }

  const doc = floatingWindow.document;
  const root = doc.getElementById("chat-window-root");

  if (!root) {
    ztoolkit.log("Chat window root not found");
    return;
  }

  // Initialize theme
  updateCurrentTheme();

  // Create chat container in floating window
  floatingContainer = createChatContainer(doc, getCurrentTheme());

  // Move container into the root (it was appended to documentElement by createChatContainer)
  if (floatingContainer.parentElement) {
    floatingContainer.parentElement.removeChild(floatingContainer);
  }
  root.appendChild(floatingContainer);

  // Style adjustments for floating window
  floatingContainer.style.display = "block";
  floatingContainer.style.position = "relative";
  floatingContainer.style.width = "100%";
  floatingContainer.style.height = "100%";
  floatingContainer.style.borderLeft = "none";
  floatingContainer.style.border = "none";

  // Hide drag bar (window has its own title bar)
  const dragBar = floatingContainer.querySelector(
    "#chat-drag-bar",
  ) as HTMLElement;
  if (dragBar) {
    dragBar.style.display = "none";
  }

  // Update mode button icon for floating mode
  updatePanelModeButtonIcon(floatingContainer, currentPanelMode);
  setupFloatingWindowPin(floatingContainer, floatingWindow);

  // Initialize chat content
  initializeFloatingChatContent();
  floatingContentInitialized = true;
}

/**
 * Common initialization logic for chat content (shared between sidebar and floating)
 */
async function initializeChatContentCommon(
  container: HTMLElement,
): Promise<void> {
  readyPanelContainers.delete(container);
  const initialization = {};
  panelInitializations.set(container, initialization);
  const isCurrent = () =>
    container.isConnected &&
    !container.ownerDocument.defaultView?.closed &&
    panelInitializations.get(container) === initialization;
  const authManager = getAuthManager();
  const context = createContext(container);
  const requestedItem = pendingPanelItem;
  pendingPanelItem = null;
  const initialReaderItem = requestedItem || getActiveReaderItem();
  if (initialReaderItem) {
    void updatePdfCheckboxVisibilityForItem(
      container,
      initialReaderItem,
      getChatManager(),
    );
  }

  // Initialize auth
  await authManager.initialize();
  if (!isCurrent()) return;
  context.updateUserBar();

  // Set auth callbacks
  authManager.addListener({
    onBalanceUpdate: () => context.updateUserBar(),
    onLoginStatusChange: () => {
      context.updateUserBar();
      // Re-fetch check-in status on login status change (e.g. auto-relogin after session expiry)
      if (authManager.isLoggedIn()) {
        refreshCheckinDisplay(container);
      }
    },
  });

  // Setup event handlers
  eventHandlerDisposers.get(container)?.();
  eventHandlerDisposers.set(container, setupEventHandlers(context));
  NextQuestionHintController.attach(context);

  // Set up chat manager callbacks
  const manager = getChatManager();
  setupChatManagerCallbacks(manager, context, container);

  // Initialize ChatManager (handles migration and session loading)
  await manager.init();
  if (!isCurrent()) return;

  // Bind the panel to the active reader item and its conversation.
  const activeItem = requestedItem || getActiveReaderItem();
  const session = await syncChatSessionForActiveItem(container, activeItem);
  if (!isCurrent()) return;

  if (session) {
    context.renderMessages(session.messages);
    context.renderExecutionPlan(session.executionPlan);
  }
  updateModelSelectorDisplay(container);
  context.updateAttachmentsPreview();

  focusInput(container);
  readyPanelContainers.add(container);
  await flushPendingPanelReadyAction();
}

function cleanupPanelIntegrations(
  container: HTMLElement | null,
  disposeEventHandlers: boolean = true,
): void {
  if (!container) {
    return;
  }
  cancelPendingStreamingTextRender(container);
  cancelPendingHistoryRenderForContainer(container);
  clearContextWindowUsageRefresh(container);
  clearApprovalTransition(getApprovalPanel(container));
  const tabTimer = tabChatRefreshTimers.get(container);
  if (tabTimer !== undefined) {
    container.ownerDocument.defaultView?.clearTimeout(tabTimer);
    tabChatRefreshTimers.delete(container);
  }
  clearReaderReadySync(container);
  if (callbackContainer === container) {
    chatManager?.setCallbacks({});
    getProviderManager().setOnProviderChange();
    callbackContainer = null;
  }
  if (disposeEventHandlers) {
    panelInitializations.delete(container);
    const root = container.querySelector<HTMLElement>(".chat-panel-root");
    if (root) unmonitorChatPanelRoot(root);
    readyPanelContainers.delete(container);
    eventHandlerDisposers.get(container)?.();
    eventHandlerDisposers.delete(container);
  }
  NextQuestionHintController.detach(container);
  tabChatRefreshRequested.delete(container);
  lastContextTabID.delete(container);
}

/**
 * Refresh chat for current item (works for both sidebar and floating)
 */
async function syncChatSessionForActiveItem(
  container: HTMLElement,
  item: Zotero.Item | null,
): Promise<ChatSession | null> {
  const useLibraryContext = pendingLibraryContext;
  pendingLibraryContext = false;
  const preserveScopedContext = pendingScopedContext;
  pendingScopedContext = false;
  const tabID = Zotero.getMainWindow().Zotero_Tabs?.selectedID;
  const manager = getChatManager();
  await manager.init();

  const session = await activatePanelTabSession(
    manager,
    item,
    tabID,
    lastContextTabID.get(container),
    useLibraryContext,
    preserveScopedContext,
  );
  if (tabID) lastContextTabID.set(container, tabID);
  moduleCurrentItem = item;
  manager.setCurrentItemKey(item?.key ?? null, item?.libraryID);
  await updatePdfCheckboxVisibilityForItem(container, item, manager);
  if (item) {
    clearReaderReadySync(container);
  } else if (tabID) {
    scheduleReaderReadySync(container, tabID);
  }
  return session;
}

function renderActiveSessionInContainer(
  container: HTMLElement,
  session: ChatSession | null,
): void {
  const manager = getChatManager();
  const chatHistory = container.querySelector("#chat-history") as HTMLElement;
  const emptyState = container.querySelector(
    "#chat-empty-state",
  ) as HTMLElement;
  if (!chatHistory || !session) {
    return;
  }

  const refreshContext = createContext(container);
  const supportsToolCalling = providerSupportsToolCalling(
    getProviderManager().getActiveProvider(),
  );
  renderMessageElementsWithMarkdownActions(
    chatHistory,
    emptyState,
    session.messages,
    () => getQuoteNavigationItem(session, moduleCurrentItem),
    {
      ...buildUserMessageEditRenderCallbacks(refreshContext, session.messages),
      onFork: (assistantMessageId) =>
        continueInNewChatFromMessage(refreshContext, assistantMessageId),
      onDeleteTurn: async (assistantMessageId) => {
        const activeSession = manager.getActiveSession();
        if (!activeSession) {
          throw new Error(getString("chat-delete-turn-failed"));
        }
        const deleted = await manager.deleteConversationTurn(
          activeSession.id,
          assistantMessageId,
        );
        if (!deleted) {
          throw new Error(getString("chat-delete-turn-failed"));
        }
        refreshContext.renderMessages(
          manager.getActiveSession()?.messages || [],
        );
      },
      onDeleteTurnError: (error) => {
        refreshContext.appendError(error.message);
      },
      onQuoteReply: (assistantMessageId) =>
        addAssistantReplyQuote(refreshContext, assistantMessageId),
      onNavigateToQuotedMessage: (quote) => {
        void navigateToQuotedMessage(refreshContext, quote);
      },
      onSummarizeReply: (assistantMessageId) =>
        copyReplyToItemNote(refreshContext, assistantMessageId),
      onSummarizeReplyError: (error) => {
        refreshContext.appendError(error.message);
      },
      onBookmarkMessage: (assistantMessageId, onDialogPresent) =>
        saveBookmarkFromMessage(
          refreshContext,
          assistantMessageId,
          onDialogPresent,
        ),
      onBookmarkMessageError: (error) => {
        refreshContext.appendError(error.message);
      },
      onOpenMessageReader: (assistantMessageId) =>
        openMessageTurnReader(refreshContext, assistantMessageId),
      onResumePresentation: (assistantMessageId) =>
        refreshContext.launchPresentation(assistantMessageId),
      onCancelPresentation: () =>
        session ? manager.cancelSessionTurn(session.id) : false,
      onCancelPresentationError: (error) => {
        refreshContext.appendError(error.message);
      },
      onMarkdownError: refreshContext.appendError,
      onRenderComplete: () => {
        rememberTabChatRenderKey(container, session, moduleCurrentItem);
        syncConversationNavigator(
          container,
          manager.getActiveSession()?.messages ?? session.messages,
          getCurrentTheme(),
        );
      },
    },
  );
  updateConversationNoteSummaryButton(
    container,
    session.messages,
    session.id,
    supportsToolCalling,
  );
  updateExecutionInsetsForContainer(container, manager, session.executionPlan);
}

/**
 * Refresh chat for current item (works for both sidebar and floating)
 * Switches to the active reader item's conversation when available.
 */
async function refreshChatForContainer(container: HTMLElement): Promise<void> {
  tabChatRefreshRequested.add(container);
  const inFlight = tabChatRefreshInFlight.get(container);
  if (inFlight) {
    await inFlight;
    return;
  }

  const run = async () => {
    do {
      tabChatRefreshRequested.delete(container);
      const tabID = Zotero.getMainWindow().Zotero_Tabs?.selectedID;
      const activeItem = pendingPanelItem || getActiveReaderItem();
      pendingPanelItem = null;
      const session = await syncChatSessionForActiveItem(container, activeItem);
      if (!container.isConnected || container.ownerDocument.defaultView?.closed)
        return;
      if (tabID !== Zotero.getMainWindow().Zotero_Tabs?.selectedID) {
        tabChatRefreshRequested.add(container);
      }
      if (tabChatRefreshRequested.has(container)) continue;
      if (shouldSkipTabChatRefresh(container, session, activeItem)) return;
      rememberTabChatRenderKey(container, session, activeItem);
      renderActiveSessionInContainer(container, session);
      focusInput(container);
    } while (tabChatRefreshRequested.has(container));
  };

  const promise = run().finally(() => {
    tabChatRefreshInFlight.delete(container);
    // A notification can arrive after the loop ends but before this cleanup.
    if (
      tabChatRefreshRequested.has(container) &&
      container.isConnected &&
      !container.ownerDocument.defaultView?.closed
    ) {
      return refreshChatForContainer(container);
    }
    return undefined;
  });
  tabChatRefreshInFlight.set(container, promise);
  await promise;
}

/**
 * Initialize chat content for floating window
 */
async function initializeFloatingChatContent(): Promise<void> {
  if (!floatingContainer) return;

  // Add tab notifier for floating window
  if (!floatingTabNotifierID) {
    floatingTabNotifierID = Zotero.Notifier.registerObserver(
      {
        notify: () => {
          if (floatingContainer) {
            scheduleTabChatRefresh(floatingContainer);
          }
        },
      },
      ["tab"],
      `${config.addonRef}-floating-tab-notifier`,
    );
  }

  await initializeChatContentCommon(floatingContainer);
}

/**
 * Close floating window
 */
function cleanupFloatingPanelIntegrations(): void {
  // Unregister tab notifier
  if (floatingTabNotifierID) {
    Zotero.Notifier.unregisterObserver(floatingTabNotifierID);
    floatingTabNotifierID = null;
  }

  cleanupPanelIntegrations(floatingContainer);
}

function closeFloatingWindow(): void {
  cleanupFloatingPanelIntegrations();

  const win = floatingWindow;
  if (win && !win.closed) {
    floatingWindowBoundsCleanup?.();
    floatingWindowBoundsCleanup = null;
    suppressFloatingUnloadTracking = true;
    win.close();
  } else {
    suppressFloatingUnloadTracking = false;
  }
  floatingWindow = null;
  floatingContainer = null;
  floatingContentInitialized = false;
  pendingPanelReadyAction = null;
}

/**
 * Show sidebar panel
 */
function showSidebarPanel(): boolean {
  const doc = Zotero.getMainWindow().document;
  const win = Zotero.getMainWindow();

  removeStaleSidebarContainers(doc);

  // Create container if not exists
  if (!chatContainer || !chatContainer.isConnected) {
    if (chatContainer) {
      cleanupPanelIntegrations(chatContainer);
      chatContainer = null;
    }
    chatContainer = createChatContainer(doc, getCurrentTheme());
    contentInitialized = false;
  }

  // Update position
  updateSidebarContainerPosition();

  // Update mode button icon
  updatePanelModeButtonIcon(chatContainer, currentPanelMode);

  // Add resize listener
  if (!resizeHandler) {
    resizeHandler = () => updateContainerSize();
    win.addEventListener("resize", resizeHandler);
  }

  // Add theme change listener
  if (!themeCleanup) {
    themeCleanup = setupThemeListener(() => {
      updateCurrentTheme();
      if (chatContainer) {
        reapplyChatContainerTheme(chatContainer);
      }
      if (floatingContainer) {
        reapplyChatContainerTheme(floatingContainer);
      }
    });

    // 启动时延迟检测主题，因为窗口可能还没完全应用暗黑模式
    // 使用 requestAnimationFrame + setTimeout 确保在 DOM 完全渲染后检测
    // MutationObserver 会处理后续的动态变化
    const reapplyTheme = () => {
      updateCurrentTheme();
      if (chatContainer) {
        reapplyChatContainerTheme(chatContainer);
      }
      if (floatingContainer) {
        reapplyChatContainerTheme(floatingContainer);
      }
    };
    // 立即检测一次
    win.requestAnimationFrame(reapplyTheme);
    // 延迟 100ms 再检测一次，确保暗黑模式已应用
    setTimeout(reapplyTheme, 100);
  }

  // Add sidebar observer
  const mainWin = win as unknown as {
    MutationObserver?: typeof MutationObserver;
  };
  const MutationObserverClass = mainWin.MutationObserver;
  const sidebar = getSidebar();
  if (!sidebarObserver && MutationObserverClass && sidebar) {
    sidebarObserver = new MutationObserverClass(() =>
      scheduleSidebarSizeSync(),
    );
    sidebarObserver.observe(sidebar, {
      attributes: true,
      attributeFilter: ["collapsed", "width", "style", "hidden"],
      childList: false,
      subtree: false,
    });
  }

  // Add tab notifier
  if (!tabNotifierID) {
    tabNotifierID = Zotero.Notifier.registerObserver(
      {
        notify: () => {
          updateContainerSize();
          const container = chatContainer;
          if (container && container.style.display !== "none") {
            scheduleTabChatRefresh(container);
          }
        },
      },
      ["tab"],
      `${config.addonRef}-chat-panel-tab-notifier`,
    );
  }

  chatContainer.style.display = "block";

  // Update toolbar button state
  updateToolbarButtonState(true);

  // Initialize chat content only once
  if (!contentInitialized) {
    contentInitialized = true;
    void initializeChatContent().catch((error) => {
      contentInitialized = false;
      ztoolkit.log("[ChatPanel] Failed to initialize sidebar chat:", error);
      if (chatContainer?.isConnected) {
        appendChatStatusMessage(
          chatContainer,
          error instanceof Error ? error.message : String(error),
          "error",
        );
      }
    });
  } else {
    // Re-bind callbacks to point to the sidebar container
    // (they may have been redirected to a floating window container)
    const manager = getChatManager();
    const context = createContext(chatContainer);
    NextQuestionHintController.ensureAttached(context);
    setupChatManagerCallbacks(manager, context, chatContainer);
    void refreshChatForContainer(chatContainer);
  }

  ztoolkit.log("Sidebar panel shown");
  return true;
}

/**
 * Hide sidebar panel
 */
function hideSidebarPanel(): void {
  if (chatContainer) {
    // The sidebar DOM and its event listeners are reused when shown again.
    cleanupPanelIntegrations(chatContainer, false);
    chatContainer.style.display = "none";
  }

  collapseSidebar();

  // Clean up listeners
  if (resizeHandler) {
    Zotero.getMainWindow().removeEventListener("resize", resizeHandler);
    resizeHandler = null;
  }

  if (sidebarObserver) {
    sidebarObserver.disconnect();
    sidebarObserver = null;
  }
  clearSidebarSizeTimer();

  if (tabNotifierID) {
    Zotero.Notifier.unregisterObserver(tabNotifierID);
    tabNotifierID = null;
  }

  ztoolkit.log("Sidebar panel hidden");
}

/**
 * Setup chat manager callbacks
 */
function setupChatManagerCallbacks(
  manager: ChatManager,
  context: ChatPanelContext,
  container: HTMLElement,
): void {
  callbackContainer = container;
  getProviderManager().setOnProviderChange(() => {
    context.updateUserBar();
    updateModelSelectorDisplay(container);
    const activeSession = manager.getActiveSession();
    if (activeSession) context.renderMessages(activeSession.messages);
  });
  const streamingMarkdown = createChatMarkdownRenderOptions({
    getCurrentItem: () =>
      getQuoteNavigationItem(manager.getActiveSession(), moduleCurrentItem),
    appendError: context.appendError,
    enableSourceActions: false,
  });
  streamingMarkdown.presentationCancelAction = {
    label: getString("chat-presentation-progress-cancel"),
    busyLabel: getString("chat-presentation-progress-cancelling"),
    onCancel: () => {
      const session = manager.getActiveSession();
      return session ? manager.cancelSessionTurn(session.id) : false;
    },
    onError: (error) => context.appendError(error.message),
  };
  manager.setCallbacks({
    onMessageUpdate: (messages) => {
      ztoolkit.log(
        "onMessageUpdate callback fired, messages:",
        messages.length,
      );
      cancelPendingStreamingTextRender(container);
      context.renderMessages(messages);
      updateModelSelectorDisplay(container);
      refreshContextWindowUsageForContainer(container);
    },
    onStreamingUpdate: (content, messageId, immediate) =>
      scheduleStreamingTextRender(
        container,
        manager,
        messageId,
        streamingMarkdown,
        content,
        immediate,
      ),
    onReasoningUpdate: (_reasoning, messageId) =>
      scheduleStreamingTextRender(
        container,
        manager,
        messageId,
        streamingMarkdown,
      ),
    onExecutionPlanUpdate: (plan) => {
      context.renderExecutionPlan(plan);
    },
    onRuntimeEvent: (event) => {
      if (manager.getActiveSession()?.id !== event.sessionId) {
        return;
      }
      if (
        event.type === "approval_requested" ||
        event.type === "approval_resolved" ||
        event.type === "user_input_requested" ||
        event.type === "user_input_resolved"
      ) {
        context.renderExecutionPlan(manager.getActiveSession()?.executionPlan);
      }
      if (event.type === "tool_completed") {
        handleNoteToolCompleted(context, event);
      }
    },
    onError: (error) => {
      ztoolkit.log("[ChatPanel] API Error:", error.message);
      context.appendError(error.message);
    },
    onPdfAttached: () => {
      if (container) {
        const attachPdfCheckbox = container.querySelector(
          "#chat-attach-pdf",
        ) as HTMLInputElement;
        if (attachPdfCheckbox) {
          attachPdfCheckbox.checked = false;
          ztoolkit.log(
            "[PDF Attach] Checkbox unchecked after successful attachment",
          );
        }
      }
    },
    onMessageComplete: async () => {
      if (container) {
        const lastAssistant = [...(manager.getActiveSession()?.messages || [])]
          .reverse()
          .find((message) => message.role === "assistant");
        if (lastAssistant) {
          finalizeAgentActivityPanel(
            container,
            lastAssistant.id,
            lastAssistant.reasoning || "",
            lastAssistant.content,
            lastAssistant.turnUsage,
          );
        }
      }
      void NextQuestionHintController.get(container)
        ?.requestForLatestCompletion()
        .catch((error) => {
          ztoolkit.log("[NextQuestionHint] request failed:", error);
        });
    },
  });
}

/**
 * Check if panel is shown (either sidebar or floating)
 */
export function isPanelShown(): boolean {
  if (currentPanelMode === "sidebar") {
    return chatContainer?.style.display === "block";
  } else {
    return floatingWindow !== null && !floatingWindow.closed;
  }
}

function trackChatPanelClosed(): void {
  if (panelVisibleSince == null) {
    return;
  }

  getAnalyticsService().track(ANALYTICS_EVENTS.chatPanelClosed, {
    panel_mode: currentPanelMode,
    open_source: panelOpenSource,
    visible_duration_ms: Math.max(0, Date.now() - panelVisibleSince),
  });
  panelVisibleSince = null;
  panelOpenSource = "unknown";
}

/**
 * Show the chat panel
 */
export function showPanel(source: ChatPanelOpenSource = "unknown"): void {
  pendingScopedContext = source === "library_scope";
  pendingLibraryContext =
    (source === "toolbar" || source === "menu") && !getActiveReaderItem();
  if (pendingLibraryContext) pendingPanelItem = null;
  // Initialize events module
  initializeEventsModule();

  // Load saved panel mode
  loadPanelMode();

  const didOpen =
    currentPanelMode === "sidebar" ? showSidebarPanel() : openFloatingWindow();
  if (!didOpen) {
    updateToolbarButtonState(false);
    return;
  } else {
    updateToolbarButtonState(true);
  }

  panelVisibleSince = Date.now();
  panelOpenSource = source;
  getAnalyticsService().track(ANALYTICS_EVENTS.chatPanelOpened, {
    panel_mode: currentPanelMode,
    open_source: source,
  });
}

function getVisibleChatContainer(): HTMLElement | null {
  return currentPanelMode === "floating" ? floatingContainer : chatContainer;
}

async function flushPendingPanelReadyAction(): Promise<void> {
  const container = getVisibleChatContainer();
  if (!container?.isConnected || !readyPanelContainers.has(container)) return;
  const action = pendingPanelReadyAction;
  if (!action) return;
  pendingPanelReadyAction = null;
  try {
    await action();
  } catch (error) {
    ztoolkit.log("[ChatPanel] Deferred panel action failed:", error);
  }
}

function runWhenPanelReady(action: () => void | Promise<void>): void {
  // Only the latest navigation request should win if the user clicks two task
  // cards while a floating window is still loading.
  pendingPanelReadyAction = action;
  void flushPendingPanelReadyAction();
}

async function syncPanelSessionForItem(options: {
  manager: ChatManager;
  item: Zotero.Item;
  session?: ChatSession | null;
  expectedSessionId?: string;
  clearAttachments?: boolean;
  syncNavigationState?: boolean;
  afterRender?: (container: HTMLElement) => void;
}): Promise<boolean> {
  const container = getVisibleChatContainer();
  if (!container?.isConnected || !readyPanelContainers.has(container)) {
    return false;
  }
  if (
    options.expectedSessionId &&
    options.manager.getActiveSession()?.id !== options.expectedSessionId
  ) {
    return false;
  }

  const context = createContext(container);
  context.setCurrentItem(options.item);
  await context.updatePdfCheckboxVisibility(options.item);
  if (
    options.expectedSessionId &&
    options.manager.getActiveSession()?.id !== options.expectedSessionId
  ) {
    return false;
  }

  const session =
    options.session ??
    (await options.manager.activateSessionForItem(options.item));
  if (
    options.expectedSessionId &&
    options.manager.getActiveSession()?.id !== options.expectedSessionId
  ) {
    return false;
  }

  if (options.syncNavigationState) {
    syncSessionNavigationState(
      context,
      container.querySelector("#chat-send-button") as HTMLButtonElement | null,
      options.manager,
    );
  }

  if (session) {
    context.renderMessages(session.messages, () =>
      options.afterRender?.(container),
    );
    context.renderExecutionPlan(session.executionPlan);
  }
  if (options.clearAttachments) {
    context.clearAttachments();
    context.updateAttachmentsPreview();
  }
  updateModelSelectorDisplay(container);
  return true;
}

/**
 * Open the panel and bind its follow-up-message context to a specific paper.
 * The deferred refresh also covers a newly created floating window.
 */
export function showPanelForItem(
  item: Zotero.Item,
  source: ChatPanelOpenSource = "unknown",
): void {
  pendingPanelItem = item;
  moduleCurrentItem = item;
  const manager = getChatManager();
  manager.setCurrentItemKey(item.key, item.libraryID);
  showPanel(source);

  if (!isPanelShown()) {
    if (pendingPanelItem === item) pendingPanelItem = null;
    return;
  }

  const syncContainer = async () => {
    moduleCurrentItem = item;
    manager.setCurrentItemKey(item.key, item.libraryID);
    if (await syncPanelSessionForItem({ manager, item })) {
      if (pendingPanelItem === item) pendingPanelItem = null;
    }
  };

  runWhenPanelReady(syncContainer);
}

async function focusRunningPresentationTaskUnsafe(
  item: Zotero.Item,
  source: Extract<
    ChatPanelOpenSource,
    "presentation_menu" | "presentation_button"
  >,
  sessionId: string,
  assistantMessageId: string,
): Promise<void> {
  const manager = getChatManager();
  const session = await manager.switchSession(sessionId);
  if (!session || manager.getActiveSession()?.id !== sessionId) return;

  moduleCurrentItem = item;
  manager.setCurrentItemKey(item.key, item.libraryID);
  pendingPanelItem = item;
  showPanel(source);
  if (!isPanelShown()) {
    if (pendingPanelItem === item) pendingPanelItem = null;
    return;
  }

  const syncAndLocate = async (): Promise<void> => {
    await syncPanelSessionForItem({
      manager,
      item,
      session,
      expectedSessionId: sessionId,
      syncNavigationState: true,
      afterRender: (container) => {
        if (pendingPanelItem === item) pendingPanelItem = null;
        const chatHistory = container.querySelector(
          "#chat-history",
        ) as HTMLElement | null;
        if (chatHistory) {
          const messageElement = scrollToAndHighlightMessage(
            chatHistory,
            assistantMessageId,
          );
          if (messageElement) {
            messageElement.setAttribute("tabindex", "-1");
            messageElement.focus({ preventScroll: true });
          }
        }
      },
    });
  };

  runWhenPanelReady(syncAndLocate);
}

/** Best-effort UI navigation must never surface as an unhandled rejection. */
export async function focusRunningPresentationTask(
  item: Zotero.Item,
  source: Extract<
    ChatPanelOpenSource,
    "presentation_menu" | "presentation_button"
  >,
  sessionId: string,
  assistantMessageId: string,
): Promise<void> {
  try {
    await focusRunningPresentationTaskUnsafe(
      item,
      source,
      sessionId,
      assistantMessageId,
    );
  } catch (error) {
    ztoolkit.log("[ChatPanel] Failed to focus presentation task:", error);
  }
}

/**
 * Bind the chat to one paper and start the dedicated presentation turn. This
 * is the only cross-module surface used by the library and panel PPT entries.
 */
export async function openPresentationForItem(
  _item: Zotero.Item,
  _prompt: string,
  _source: Extract<
    ChatPanelOpenSource,
    "presentation_menu" | "presentation_button"
  >,
  _settings: PresentationLaunchSettings,
  _onTaskReady?: (focusTask: () => void) => void,
  _expectedActiveSession: ChatSession | null = null,
): Promise<boolean> {
  return false;
}

/**
 * Hide the chat panel
 */
export function hidePanel(): void {
  trackChatPanelClosed();
  if (currentPanelMode === "sidebar") {
    hideSidebarPanel();
  } else {
    closeFloatingWindow();
  }

  // Update toolbar button pressed state
  updateToolbarButtonState(false);
}

/**
 * Update toolbar button pressed state
 */
function updateToolbarButtonState(pressed: boolean): void {
  const doc = Zotero.getMainWindow().document;
  const button = doc.getElementById(
    `${config.addonRef}-toolbar-button`,
  ) as HTMLElement;
  if (button) {
    if (pressed) {
      button.style.backgroundColor = "var(--fill-quinary)";
      button.style.boxShadow = "inset 0 1px 3px rgba(0,0,0,0.2)";
    } else {
      button.style.backgroundColor = "transparent";
      button.style.boxShadow = "none";
    }
  }
}

/**
 * Sync sidebar state based on panel visibility and mode
 */
function syncSidebarState(): void {
  if (isPanelShown() && currentPanelMode === "sidebar") {
    // Sidebar panel is open - update position
    updateSidebarContainerPosition();
    refreshChatForCurrentItem();
  } else if (!isPanelShown() && currentPanelMode === "sidebar") {
    // Sidebar panel is closed - collapse sidebar
    collapseSidebar();
  }
}

/**
 * Register global tab notifier for sidebar sync
 */
function registerGlobalTabNotifier(): void {
  if (globalTabNotifierID) return;

  globalTabNotifierID = Zotero.Notifier.registerObserver(
    createPanelTabObserver(
      () => Zotero.getMainWindow().Zotero_Tabs,
      () => {
        if (isPanelShown()) hidePanel();
      },
      syncSidebarState,
    ),
    ["tab"],
    `${config.addonRef}-global-tab-notifier`,
  );
  ztoolkit.log("Global tab notifier registered");
}

/**
 * Unregister global tab notifier
 */
function unregisterGlobalTabNotifier(): void {
  if (globalTabNotifierID) {
    Zotero.Notifier.unregisterObserver(globalTabNotifierID);
    globalTabNotifierID = null;
    ztoolkit.log("Global tab notifier unregistered");
  }
}

/**
 * Toggle the chat panel
 */
export function togglePanel(source: ChatPanelOpenSource = "unknown"): void {
  if (isPanelShown()) {
    hidePanel();
  } else {
    showPanel(source);
  }
}

/**
 * Register toolbar button on a main window (supports Zotero 11 multi-window)
 */
export function registerToolbarButton(targetWin?: Window): void {
  const win = targetWin ?? Zotero.getMainWindow();
  const doc = win?.document;
  if (!doc) {
    return;
  }

  const existingButton = doc.getElementById(
    `${config.addonRef}-toolbar-button`,
  ) as HTMLElement | null;
  if (existingButton) {
    return;
  }

  const anchor = doc.querySelector(
    "#zotero-tabs-toolbar > .zotero-tb-separator",
  );
  if (!anchor) {
    ztoolkit.log("Tabs toolbar separator not found");
    return;
  }

  const button = ztoolkit.UI.insertElementBefore(
    {
      tag: "div",
      namespace: "html",
      id: `${config.addonRef}-toolbar-button`,
      attributes: {
        title: getString(
          "chat-toolbar-button-tooltip" as Parameters<typeof getString>[0],
        ),
      },
      styles: {
        backgroundImage: `url(chrome://${config.addonRef}/content/icons/favicon.svg)`,
        backgroundRepeat: "no-repeat",
        backgroundPosition: "center",
        backgroundSize: "18px",
        display: "flex",
        width: "28px",
        height: "28px",
        alignItems: "center",
        borderRadius: "5px",
        cursor: "pointer",
      },
    },
    anchor.nextElementSibling as Element,
  ) as HTMLElement;

  button.addEventListener("click", () => togglePanel("toolbar"));

  // Register global tab notifier for sidebar sync across tabs
  registerGlobalTabNotifier();

  // Initialize guide prefs and show guide if needed
  Guide.initPrefs();
  win.setTimeout(() => {
    Guide.showToolbarGuideIfNeed(win as _ZoteroTypes.MainWindow);
  }, 500);

  ztoolkit.log("Toolbar button registered", button);
}

/**
 * Unregister toolbar button from a specific main window, or all main windows when omitted
 */
export function unregisterToolbarButton(targetWin?: Window): void {
  if (targetWin) {
    targetWin.document
      ?.getElementById(`${config.addonRef}-toolbar-button`)
      ?.remove();
    return;
  }

  for (const win of Zotero.getMainWindows()) {
    win.document?.getElementById(`${config.addonRef}-toolbar-button`)?.remove();
  }

  // Unregister global tab notifier
  unregisterGlobalTabNotifier();
}

/**
 * Create context for event handlers
 */
function clearPendingQuotedMessages(context: ChatPanelContext): void {
  if (pendingQuotedMessages.length === 0) return;
  pendingQuotedMessages = [];
  context.updateAttachmentsPreview();
}

function resolveReaderPaper(
  session: ChatSession,
  message: ChatMessage,
  canUseSessionPaper: boolean,
): Zotero.Item | null {
  const scope = session.scopeItemKeys ?? [];
  const sourceKeys = collectNoteSummarySourceItemKeys([message]);
  if (sourceKeys.length === 0) {
    if (scope.length === 1) return getItemByLibraryKey(scope[0]);
    return canUseSessionPaper && scope.length === 0
      ? getItemByLibraryKey(
          session.lastActiveItemKey,
          session.lastActiveItemLibraryID,
        )
      : null;
  }

  let paper: Zotero.Item | null = null;
  for (const key of sourceKeys) {
    const evidenceLibraries = new Set(
      message.evidence
        ?.filter((record) => record.itemKey === key)
        .flatMap((record) =>
          record.libraryID === undefined ? [] : [record.libraryID],
        ),
    );
    if (evidenceLibraries.size > 1) return null;
    const libraryId =
      evidenceLibraries.values().next().value ??
      (scope.includes(key)
        ? Zotero.Libraries.userLibraryID
        : session.lastActiveItemLibraryID);
    const item = getItemByLibraryKey(key, libraryId);
    if (!item) return null;
    const parent = item.parentItem ?? item;
    if (paper && parent.id !== paper.id) return null;
    paper = parent;
  }
  return paper;
}

function buildReaderBookmarksFromSession(
  session: ChatSession,
): BookmarkRecord[] {
  const lastPaperChange = session.messages.findLastIndex(
    isItemContextTransition,
  );
  return session.messages.flatMap((message, index) => {
    if (!canReadAssistantReply(message)) return [];
    let paper: Zotero.Item | null = null;
    try {
      paper = resolveReaderPaper(session, message, index > lastPaperChange);
    } catch (error) {
      ztoolkit.log("[BookmarkReader] Failed to resolve reply paper:", error);
    }
    return [
      {
        id: message.id,
        libraryId: paper?.libraryID ?? 0,
        folderId: null,
        type: "message" as const,
        title: deriveBookmarkTitleForAssistantReply(
          session.messages,
          message.id,
          message.content,
        ),
        content: message.content,
        sessionId: session.id,
        messageId: message.id,
        itemKey: paper?.key ?? null,
        itemLibraryId: paper?.libraryID ?? null,
        pageUrl: null,
        createdAt: message.timestamp,
        updatedAt: message.timestamp,
      },
    ];
  });
}

export async function openBookmarkReaderForContext(
  context: ChatPanelContext,
  bookmarks: BookmarkRecord[],
  startIndex: number,
): Promise<void> {
  const manager = getChatManager();
  await openBookmarkReader(bookmarks, startIndex, {
    loadSession: (sessionId) => manager.getSessionById(sessionId),
    subscribeToConversationDeletion: (listener) =>
      manager.subscribeToConversationDeletion(listener),
    onQuoteAssistantExcerpt: (messageId, excerpt) => {
      quoteAssistantReplySelection(context, messageId, excerpt);
    },
    onJumpToChat: async (quote) => {
      try {
        const navigated = await navigateToBookmarkQuote(context, quote);
        if (navigated) {
          closeBookmarkReader();
        }
      } catch (error) {
        context.appendError(
          error instanceof Error
            ? error.message
            : getString("chat-bookmark-open-unavailable"),
        );
      }
    },
    onClose: () => {},
    onCopySuccess: (message) => context.appendSuccess(message),
    onBookmarkError: (message) => context.appendError(message),
    isBookmarkSaved: async (bookmark) => {
      if (!bookmark.sessionId || !bookmark.messageId) {
        return false;
      }
      const saved = await getBookmarkService().findBookmarkByMessage(
        bookmark.sessionId,
        bookmark.messageId,
      );
      return Boolean(saved);
    },
    onToggleBookmark: (bookmark, readerHost) =>
      toggleReaderBookmark(context, bookmark, readerHost),
  });
}

export async function openMessageTurnReader(
  context: ChatPanelContext,
  assistantMessageId: string,
): Promise<void> {
  const session = context.chatManager.getActiveSession();
  if (!session) {
    return;
  }
  const bookmarks = buildReaderBookmarksFromSession(session);
  const index = bookmarks.findIndex(
    (bookmark) => bookmark.messageId === assistantMessageId,
  );
  if (index < 0) {
    return;
  }
  await openBookmarkReaderForContext(context, bookmarks, index);
}

export function bookmarkToQuotedMessageRef(
  bookmark: BookmarkRecord,
): QuotedMessageRef | null {
  if (
    bookmark.type !== "message" ||
    !bookmark.sessionId ||
    !bookmark.messageId
  ) {
    return null;
  }
  return {
    sessionId: bookmark.sessionId,
    messageId: bookmark.messageId,
    role: "assistant",
    preview: bookmark.title,
    contentSnapshot: bookmark.content || bookmark.title,
    timestamp: bookmark.createdAt,
  };
}

type QuotedMessageNavigationFailureMessageId =
  | "chat-quoted-reply-unavailable"
  | "chat-bookmark-open-unavailable";

export interface NavigateToQuotedMessageOptions {
  failureMessageId?: QuotedMessageNavigationFailureMessageId;
  align?: "center" | "start";
}

function attemptScrollToQuotedMessage(
  context: ChatPanelContext,
  messageId: string,
  options: NavigateToQuotedMessageOptions = {},
): Promise<boolean | null> {
  const scrollOptions = {
    align: options.align,
    topPadding: options.align === "start" ? 16 : undefined,
  };
  const chatHistory = context.container.querySelector(
    "#chat-history",
  ) as HTMLElement | null;
  if (!chatHistory) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    ensureRenderedMessage(chatHistory, messageId, (element, cancelled) => {
      if (cancelled) {
        resolve(null);
        return;
      }
      if (!element) {
        resolve(false);
        return;
      }
      resolve(
        Boolean(
          scrollToAndHighlightMessage(chatHistory, messageId, scrollOptions),
        ),
      );
    });
  });
}

async function restoreSessionNavigation(
  context: ChatPanelContext,
  previousSessionId: string | null,
  isLatestNavigation: () => boolean,
): Promise<void> {
  if (!previousSessionId) {
    return;
  }
  const manager = context.chatManager;
  if (manager.getActiveSession()?.id === previousSessionId) {
    return;
  }
  const restored = await manager.switchSession(previousSessionId);
  if (!restored || !isLatestNavigation()) {
    return;
  }
  clearPendingQuotedMessages(context);
  const item = getItemByLibraryKey(
    restored.lastActiveItemKey,
    restored.lastActiveItemLibraryID,
  );
  context.setCurrentItem(item);
  await context.updatePdfCheckboxVisibility(item);
  if (!isLatestNavigation() || manager.getActiveSession()?.id !== restored.id) {
    return;
  }
  context.renderMessages(restored.messages);
  context.renderExecutionPlan(restored.executionPlan);
  updateModelSelectorDisplay(context.container);
  syncSendButtonState(
    context.container.querySelector(
      "#chat-send-button",
    ) as HTMLButtonElement | null,
    manager,
  );
}

async function renderSessionAndScrollToMessage(
  context: ChatPanelContext,
  session: ChatSession,
  messageId: string,
  isLatestNavigation: () => boolean,
  options: NavigateToQuotedMessageOptions = {},
): Promise<boolean | null> {
  const manager = context.chatManager;
  if (!isLatestNavigation() || manager.getActiveSession()?.id !== session.id) {
    return false;
  }
  return new Promise<boolean | null>((resolve) => {
    context.renderMessages(session.messages, () => {
      void attemptScrollToQuotedMessage(context, messageId, options).then(
        (scrolled) => {
          if (
            !isLatestNavigation() ||
            manager.getActiveSession()?.id !== session.id
          ) {
            resolve(false);
            return;
          }
          resolve(scrolled);
        },
      );
    });
    context.renderExecutionPlan(session.executionPlan);
    updateModelSelectorDisplay(context.container);
    syncSendButtonState(
      context.container.querySelector(
        "#chat-send-button",
      ) as HTMLButtonElement | null,
      manager,
    );
  });
}

export async function navigateToBookmarkQuote(
  context: ChatPanelContext,
  quote: QuotedMessageRef,
): Promise<boolean> {
  const session = await context.chatManager.getSessionById(quote.sessionId);
  if (!session) {
    context.appendError(getString("chat-bookmark-session-missing"));
    return false;
  }
  const targetMessageId = resolveBookmarkJumpMessageId(
    session.messages,
    quote.messageId,
  );
  if (!targetMessageId) {
    context.appendError(getString("chat-bookmark-open-unavailable"));
    return false;
  }
  return navigateToQuotedMessage(
    context,
    {
      ...quote,
      messageId: targetMessageId,
    },
    {
      failureMessageId: "chat-bookmark-open-unavailable",
      align: "start",
    },
  );
}

export async function navigateToBookmarkMessage(
  context: ChatPanelContext,
  bookmark: BookmarkRecord,
): Promise<boolean> {
  const quote = bookmarkToQuotedMessageRef(bookmark);
  if (!quote) {
    context.appendError(getString("chat-bookmark-open-unavailable"));
    return false;
  }
  return navigateToBookmarkQuote(context, quote);
}

export async function navigateToQuotedMessage(
  context: ChatPanelContext,
  quote: QuotedMessageRef,
  options: NavigateToQuotedMessageOptions = {},
): Promise<boolean> {
  const failureMessageId =
    options.failureMessageId ?? "chat-quoted-reply-unavailable";
  const reportFailure = () => {
    context.appendError(getString(failureMessageId));
  };

  const navigationGeneration =
    (quotedMessageNavigationGenerations.get(context.container) || 0) + 1;
  quotedMessageNavigationGenerations.set(
    context.container,
    navigationGeneration,
  );
  const isLatestNavigation = () =>
    quotedMessageNavigationGenerations.get(context.container) ===
    navigationGeneration;
  const manager = context.chatManager;
  const currentSession = manager.getActiveSession();
  const previousSessionId = currentSession?.id ?? null;

  const scrollToTargetInSession = async (
    session: ChatSession,
  ): Promise<boolean | null> => {
    if (!session.messages.some((message) => message.id === quote.messageId)) {
      return false;
    }
    if (manager.getActiveSession()?.id !== session.id) {
      return false;
    }
    let scrolled = await attemptScrollToQuotedMessage(
      context,
      quote.messageId,
      options,
    );
    if (scrolled === null || !isLatestNavigation()) return null;
    if (!scrolled) {
      scrolled = await renderSessionAndScrollToMessage(
        context,
        session,
        quote.messageId,
        isLatestNavigation,
        options,
      );
    }
    return isLatestNavigation() ? scrolled : null;
  };

  if (currentSession?.id === quote.sessionId) {
    const session =
      (await manager.getSessionById(quote.sessionId)) ?? currentSession;
    const scrolled = await scrollToTargetInSession(session);
    if (scrolled === null) return false;
    if (!isLatestNavigation()) {
      return false;
    }
    if (!scrolled) {
      reportFailure();
      return false;
    }
    return true;
  }

  const sourceSession = await manager.switchSession(quote.sessionId);
  if (!isLatestNavigation()) {
    await restoreSessionNavigation(
      context,
      previousSessionId,
      isLatestNavigation,
    );
    return false;
  }
  if (!sourceSession) {
    reportFailure();
    return false;
  }
  if (manager.getActiveSession()?.id !== quote.sessionId) {
    reportFailure();
    return false;
  }

  clearPendingQuotedMessages(context);
  const item = getItemByLibraryKey(
    sourceSession.lastActiveItemKey,
    sourceSession.lastActiveItemLibraryID,
  );
  context.setCurrentItem(item);
  await context.updatePdfCheckboxVisibility(item);
  if (
    !isLatestNavigation() ||
    manager.getActiveSession()?.id !== sourceSession.id
  ) {
    await restoreSessionNavigation(
      context,
      previousSessionId,
      isLatestNavigation,
    );
    return false;
  }

  const scrolled = await scrollToTargetInSession(sourceSession);
  if (scrolled === null) return false;
  if (!isLatestNavigation()) {
    if (!scrolled) {
      await restoreSessionNavigation(
        context,
        previousSessionId,
        isLatestNavigation,
      );
    }
    return false;
  }
  if (!scrolled) {
    await restoreSessionNavigation(
      context,
      previousSessionId,
      isLatestNavigation,
    );
    if (isLatestNavigation()) {
      reportFailure();
    }
    return false;
  }
  return true;
}

function addAssistantReplyQuote(
  context: ChatPanelContext,
  assistantMessageId: string,
  excerpt?: string,
): void {
  const session = context.chatManager.getActiveSession();
  const message = session?.messages.find(
    (candidate) => candidate.id === assistantMessageId,
  );
  if (!session || !message || !canQuoteAssistantReply(message)) {
    context.appendError(getString("chat-quoted-reply-unavailable"));
    return;
  }

  const fullVisibleContent = formatMarkdownForMessageCopy(message.content, {
    evidenceRecords: message.evidence,
  });
  const normalizedExcerpt = excerpt?.trim();
  const visibleContent = normalizedExcerpt || fullVisibleContent;
  if (!canQuoteAssistantReply(message, visibleContent)) {
    context.appendError(getString("chat-quoted-reply-unavailable"));
    return;
  }

  pendingQuotedMessages = appendPendingQuotedMessage(
    pendingQuotedMessages,
    createQuotedMessageRef(session.id, message, visibleContent),
    { replaceSameMessageId: Boolean(normalizedExcerpt) },
  );
  syncPendingAttachmentsPreviews(context.container);
  focusInput(context.container);
}

function cloneAttachmentState(state: AttachmentState): AttachmentState {
  return {
    pendingImages: [...state.pendingImages],
    pendingFiles: [...state.pendingFiles],
    pendingSelectedText: state.pendingSelectedText,
    pendingQuotedMessages: [...state.pendingQuotedMessages],
  };
}

function renderPendingAttachmentsPreview(container: HTMLElement): void {
  updateAttachmentsPreviewDisplay(
    container,
    {
      pendingImages,
      pendingFiles,
      pendingSelectedText,
      pendingQuotedMessages,
    },
    {
      onRemoveImage: (index) => {
        if (index < 0 || index >= pendingImages.length) return;
        pendingImages = pendingImages.filter(
          (_image, imageIndex) => imageIndex !== index,
        );
        syncPendingAttachmentsPreviews(container);
      },
      onRemoveQuote: (index) => {
        if (index < 0 || index >= pendingQuotedMessages.length) return;
        pendingQuotedMessages = pendingQuotedMessages.filter(
          (_quote, quoteIndex) => quoteIndex !== index,
        );
        syncPendingAttachmentsPreviews(container);
      },
      onRemoveSelectedText: () => {
        pendingSelectedText = null;
        syncPendingAttachmentsPreviews(container);
      },
      onNavigateQuote: (quote) => {
        void navigateToQuotedMessage(createContext(container), quote);
      },
    },
  );
}

function syncPendingAttachmentsPreviews(extraContainer?: HTMLElement): void {
  const containers = new Set<HTMLElement>();
  if (chatContainer) containers.add(chatContainer);
  if (floatingContainer) containers.add(floatingContainer);
  if (extraContainer) containers.add(extraContainer);
  for (const container of containers) {
    if (container.isConnected) renderPendingAttachmentsPreview(container);
  }
}

async function continueInNewChatFromMessage(
  context: ChatPanelContext,
  assistantMessageId: string,
): Promise<void> {
  try {
    const forkedSession =
      await context.chatManager.forkCurrentSessionAtMessage(assistantMessageId);
    const item = getItemByLibraryKey(
      forkedSession.lastActiveItemKey,
      forkedSession.lastActiveItemLibraryID,
    );
    context.setCurrentItem(item);

    context.clearAttachments();
    context.updateAttachmentsPreview();
    context.renderMessages(forkedSession.messages);
    context.renderExecutionPlan(forkedSession.executionPlan);
    updateModelSelectorDisplay(context.container);
    syncSendButtonState(
      context.container.querySelector(
        "#chat-send-button",
      ) as HTMLButtonElement | null,
      context.chatManager,
    );
    await context.updatePdfCheckboxVisibility(item);
    focusInput(context.container);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    context.appendError(
      `${getString("chat-continue-in-new-chat-failed")}: ${message}`,
    );
    throw error;
  }
}

function reapplyChatContainerTheme(container: HTMLElement): void {
  applyThemeToContainer(container);
  const theme = getCurrentTheme();
  void reapplyReadingStatsPanelTheme(container, theme);
  void reapplyBookmarkManagerPanelTheme(container, theme);
  const manager = getChatManager();
  const session = manager.getActiveSession();
  if (!session) {
    return;
  }

  const context = createContext(container);
  context.renderExecutionPlan(session.executionPlan);

  const chatHistory = container.querySelector(
    "#chat-history",
  ) as HTMLElement | null;
  const prevScrollTop = chatHistory?.scrollTop ?? 0;
  const wasNearBottom = chatHistory
    ? shouldAutoScrollChatHistory(chatHistory)
    : true;

  context.renderMessages(session.messages, () => {
    if (chatHistory && !wasNearBottom) {
      chatHistory.scrollTop = prevScrollTop;
    }
  });
}

function createContext(container: HTMLElement): ChatPanelContext {
  const manager = getChatManager();
  const authManager = getAuthManager();

  const context: ChatPanelContext = {
    container: container,
    chatManager: manager,
    authManager,
    getCurrentItem: () => {
      if (!moduleCurrentItem) {
        moduleCurrentItem = getActiveReaderItem();
        if (moduleCurrentItem && container) {
          updatePdfCheckboxVisibilityForItem(
            container,
            moduleCurrentItem,
            manager,
          );
        }
      }
      return moduleCurrentItem;
    },
    setCurrentItem: (item: Zotero.Item | null) => {
      moduleCurrentItem = item;
      if (container) {
        void updatePdfCheckboxVisibilityForItem(container, item, manager);
      }
    },
    getTheme: getCurrentTheme,
    getAttachmentState: () =>
      cloneAttachmentState({
        pendingImages,
        pendingFiles,
        pendingSelectedText,
        pendingQuotedMessages,
      }),
    setAttachmentState: (state) => {
      const nextState = cloneAttachmentState(state);
      pendingImages = nextState.pendingImages;
      pendingFiles = nextState.pendingFiles;
      pendingSelectedText = nextState.pendingSelectedText;
      pendingQuotedMessages = nextState.pendingQuotedMessages;
    },
    clearAttachments: () => {
      pendingImages = [];
      pendingFiles = [];
      pendingSelectedText = null;
      pendingQuotedMessages = [];
    },
    updateAttachmentsPreview: () => {
      if (container) {
        syncPendingAttachmentsPreviews(container);
      }
    },
    updateUserBar: () => {
      if (container) {
        updateUserBarDisplay(container);
      }
    },
    updatePdfCheckboxVisibility: async (item: Zotero.Item | null) => {
      if (container) {
        await updatePdfCheckboxVisibilityForItem(container, item, manager);
      }
    },
    summarizeConversationToNote: () => summarizeConversationToNote(context),
    launchPresentation: async (_assistantMessageId?: string) => {
      return false;
    },
    renderMessages: (
      messages: ChatMessage[],
      onRenderComplete?: () => void,
    ) => {
      if (container) {
        cancelPendingStreamingTextRender(container);
        const chatHistory = container.querySelector(
          "#chat-history",
        ) as HTMLElement;
        const planPanel = container.querySelector(
          "#chat-execution-plan-panel",
        ) as HTMLElement;
        const emptyState = container.querySelector(
          "#chat-empty-state",
        ) as HTMLElement;
        const session = manager.getActiveSession();
        const supportsToolCalling = providerSupportsToolCalling(
          getProviderManager().getActiveProvider(),
        );
        const queueFailureErrorId = session
          ? sessionTurnQueue.snapshot(session.id).failureErrorId
          : undefined;
        const retryableErrorMessageId = queueFailureErrorId;
        if (chatHistory) {
          renderMessageElementsWithMarkdownActions(
            chatHistory,
            emptyState,
            messages,
            () => getQuoteNavigationItem(session, moduleCurrentItem),
            {
              ...buildUserMessageEditRenderCallbacks(context, messages),
              retryableErrorMessageId,
              onRetry: async () => {
                if (
                  session &&
                  retryableErrorMessageId &&
                  (await sessionTurnQueue.retry(
                    session.id,
                    retryableErrorMessageId,
                  ))
                ) {
                  return;
                }
                throw new Error(getString("chat-retry-unavailable"));
              },
              onFork: (assistantMessageId) =>
                continueInNewChatFromMessage(context, assistantMessageId),
              onDeleteTurn: async (assistantMessageId) => {
                const activeSession = manager.getActiveSession();
                if (!activeSession) {
                  throw new Error(getString("chat-delete-turn-failed"));
                }
                const deleted = await manager.deleteConversationTurn(
                  activeSession.id,
                  assistantMessageId,
                );
                if (!deleted) {
                  throw new Error(getString("chat-delete-turn-failed"));
                }
                context.renderMessages(
                  manager.getActiveSession()?.messages || [],
                );
              },
              onDeleteTurnError: (error) => {
                context.appendError(error.message);
              },
              onQuoteReply: (assistantMessageId) =>
                addAssistantReplyQuote(context, assistantMessageId),
              onNavigateToQuotedMessage: (quote) => {
                void navigateToQuotedMessage(context, quote);
              },
              onSummarizeReply: (assistantMessageId) =>
                copyReplyToItemNote(context, assistantMessageId),
              onSummarizeReplyError: (error) => {
                context.appendError(error.message);
              },
              onBookmarkMessage: (assistantMessageId, onDialogPresent) =>
                saveBookmarkFromMessage(
                  context,
                  assistantMessageId,
                  onDialogPresent,
                ),
              onBookmarkMessageError: (error) => {
                context.appendError(error.message);
              },
              onOpenMessageReader: (assistantMessageId) =>
                openMessageTurnReader(context, assistantMessageId),
              onResumePresentation: (assistantMessageId) =>
                context.launchPresentation(assistantMessageId),
              onResumePresentationError: (error) => {
                ztoolkit.log(
                  "[ChatPanel] Failed to resume presentation:",
                  error,
                );
                context.appendError(
                  `${getString("chat-presentation-progress-resume-failed")}: ${error.message}`,
                );
              },
              onCancelPresentation: () =>
                session ? manager.cancelSessionTurn(session.id) : false,
              onCancelPresentationError: (error) => {
                ztoolkit.log(
                  "[ChatPanel] Failed to cancel presentation:",
                  error,
                );
                context.appendError(error.message);
              },
              onMarkdownError: context.appendError,
              onRenderComplete: () => {
                rememberTabChatRenderKey(
                  container,
                  manager.getActiveSession(),
                  moduleCurrentItem,
                );
                syncConversationNavigator(
                  container,
                  messages,
                  getCurrentTheme(),
                );
                refreshContextWindowUsageForContainer(container);
                onRenderComplete?.();
              },
            },
          );
        }
        updateConversationNoteSummaryButton(
          container,
          messages,
          session?.id,
          supportsToolCalling,
        );
        if (planPanel) {
          updateExecutionInsetsForContainer(
            container,
            manager,
            manager.getActiveSession()?.executionPlan,
          );
        }
        NextQuestionHintController.ensureAttached(context);
      }
    },
    renderExecutionPlan: (plan?: ExecutionPlan) => {
      if (!container) return;
      updateExecutionInsetsForContainer(container, manager, plan);
    },
    appendError: (errorMessage: string) => {
      ztoolkit.log(
        "[ChatPanel] appendError called:",
        errorMessage.substring(0, 100),
      );
      appendChatStatusMessage(container, errorMessage, "error");
    },
    appendSuccess: (message: string) => {
      appendChatStatusMessage(container, message, "success");
    },
  };

  return context;
}

/**
 * Initialize chat content and event handlers (for sidebar)
 */
async function initializeChatContent(): Promise<void> {
  if (!chatContainer) return;
  await initializeChatContentCommon(chatContainer);
}

/**
 * Refresh chat content for current item (for sidebar)
 */
async function refreshChatForCurrentItem(): Promise<void> {
  if (!chatContainer) return;
  await refreshChatForContainer(chatContainer);
}

/**
 * Unregister all and clean up
 */
export async function unregisterAll(): Promise<void> {
  // Close floating window
  closeFloatingWindow();

  // Remove container
  if (chatContainer) {
    cancelPendingStreamingTextRender(chatContainer);
    cleanupPanelIntegrations(chatContainer);
    chatContainer.remove();
    chatContainer = null;
  }

  // Reset initialization flags
  contentInitialized = false;
  floatingContentInitialized = false;

  // Remove toolbar button
  unregisterToolbarButton();

  // Clean up listeners
  if (resizeHandler) {
    Zotero.getMainWindow().removeEventListener("resize", resizeHandler);
    resizeHandler = null;
  }

  if (sidebarObserver) {
    sidebarObserver.disconnect();
    sidebarObserver = null;
  }
  clearSidebarSizeTimer();

  if (tabNotifierID) {
    Zotero.Notifier.unregisterObserver(tabNotifierID);
    tabNotifierID = null;
  }

  // Clean up theme listener
  if (themeCleanup) {
    themeCleanup();
    themeCleanup = null;
  }

  // Destroy chat manager — await so DB writes complete before StorageDatabase is torn down
  if (chatManager) {
    sessionTurnQueue.clearAll();
    await chatManager.destroy();
    chatManager = null;
  }

  // Clear attachment state
  pendingImages = [];
  pendingFiles = [];
  pendingSelectedText = null;
  pendingQuotedMessages = [];
  moduleCurrentItem = null;
  pendingPanelItem = null;
}

/**
 * Add selected text as attachment
 */
export function quoteAssistantReplySelection(
  context: ChatPanelContext,
  assistantMessageId: string,
  excerpt: string,
): void {
  addAssistantReplyQuote(context, assistantMessageId, excerpt);
}

export function addSelectedTextAttachment(text: string): void {
  pendingSelectedText = text;
  syncPendingAttachmentsPreviews(chatContainer || undefined);
}

export function addImageAttachment(image: ImageAttachment): void {
  pendingImages = [...pendingImages, image];
  syncPendingAttachmentsPreviews(chatContainer || undefined);
}
