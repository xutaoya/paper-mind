import { clearPref, getPref, setPref } from "../../utils/prefs";
import { getString } from "../../utils/locale";
import {
  createAbortController,
  type ManagedAbortController,
} from "../../utils/abort";
import type {
  ChatMessage,
  ImageAttachment,
  QuotedMessageRef,
} from "../../types/chat";
import {
  buildExternalAgentHistoryFingerprints,
  buildExternalAgentPromptText,
  extractExternalAgentHistory,
  planExternalAgentHistorySync,
  type SyncedHistoryEntry,
} from "../antigravity/ExternalAgentPromptContext";
import type {
  AntigravityEnvironmentSnapshot,
  AntigravityModelInfo,
  AntigravityPermissionDecision,
  AntigravityPermissionRequest,
  AntigravityPromptBlock,
  AntigravityPromptResult,
  AntigravityTurnCallbacks,
  ChatEngineMode,
} from "../antigravity/AntigravityTypes";
import { getAntigravityService } from "../antigravity/AntigravityService";
import { ZoteroMcpHttpServer } from "../antigravity/ZoteroMcpHttpServer";
import {
  prepareAntigravityWorkspace,
  removeAntigravityWorkspace,
} from "../antigravity/AntigravityWorkspaceBuilder";
import {
  formatAntigravityToolArgs,
  pickAntigravityPermissionOption,
  shouldAutoAllowAntigravityPermission,
} from "../antigravity/AntigravityFormatting";
import {
  detectCodexEnvironment,
  fastVerifyCodexEnvironment,
  getCodexCustomBinaryPath,
  isCodexAuthRequiredError,
} from "./CodexBinaryService";
import {
  getCodexOfficialInstallCommand,
  installOfficialCodexCli,
  loginOfficialCodexCli,
  updateOfficialCodexCli,
} from "./CodexInstaller";
import {
  CodexAppServerClient,
  type CodexMcpServerConfig,
} from "./CodexAppServerClient";

const DEFAULT_CODEX_REASONING_EFFORTS = ["low", "medium", "high", "xhigh"];

export function formatCodexReasoningEffortLabel(effort: string): string {
  switch (effort.trim().toLowerCase()) {
    case "none":
      return "None";
    case "minimal":
      return "Minimal";
    case "low":
      return "Low";
    case "medium":
      return "Medium";
    case "high":
      return "High";
    case "xhigh":
      return "XHigh";
    case "max":
      return "Max";
    case "ultra":
      return "Ultra";
    default:
      return effort.trim();
  }
}

export interface CodexRunTurnRequest {
  sessionId: string;
  content: string;
  item?: Zotero.Item | null;
  images?: ImageAttachment[];
  selectedText?: string;
  quotedMessages?: QuotedMessageRef[];
  historyMessages?: ChatMessage[];
  modelId?: string;
  reasoningEffort?: string;
  abortSignal?: AbortSignal;
}

type SnapshotListener = (snapshot: AntigravityEnvironmentSnapshot) => void;
type ModeListener = (mode: ChatEngineMode) => void;

const CODEX_DEVELOPER_INSTRUCTIONS = [
  "You are running inside PaperMind for Zotero in Codex Mode.",
  "When the user asks about the currently open paper or their Zotero library, always inspect real content via the connected `zotero-papermind` MCP tools (e.g., `get_paper_metadata`, `get_outline`, `list_sections`, `get_paper_section`, `get_pages`, `get_full_text`, `search_paper_content`, `get_annotations`, `search_items`, `search_fulltext`) before answering. Read `CURRENT_PAPER.md` in the workspace if you need the active paper's `itemKey` or metadata.",
  "Do NOT use shell/terminal commands (such as `ls`, `find`, `cat`, `file`, or `pdftotext`) to locate or inspect Zotero PDF files on disk — the `zotero-papermind` MCP tools already provide extracted paper text, outlines, pages, and MinerU cache directly.",
  "Answer in the user's language, clearly separating findings reported in the source from your own inferences. Never fabricate citations, page numbers, numbers, or item keys.",
  "Interactive PaperMind rendering conventions:",
  "1) Page jump links: when citing a specific page or figure/table from the PDF, include the 1-based page number inline in parentheses like `(p. 5)` or `(第 5 页)` so PaperMind can jump directly to that page.",
  '2) Source cards: when synthesizing multiple papers, notes, annotations, or web sources, you may summarize brief grounded bullets inside `<source-group label="Title" type="paper|item|note|annotation|web" key="ITEMKEY" page="5">...</source-group>` (using only exact keys/URLs/pages returned by tools). Keep long explanations and paper walkthroughs in regular Markdown outside `<source-group>`.',
  "3) Math & equation hover preview: write inline math with `$...$` and display equations on their own lines with `$$...$$`; preserve equation numbers using `\\tag{...}` and reference them as `式 (1)` or `Eq. (1)` so PaperMind enables hover equation previews.",
].join("\n");

function normalizeCachedModels(raw: unknown): AntigravityModelInfo[] {
  if (!Array.isArray(raw)) return [];
  const models: AntigravityModelInfo[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const modelId = typeof obj.modelId === "string" ? obj.modelId.trim() : "";
    const name = typeof obj.name === "string" ? obj.name.trim() : "";
    if (!modelId || seen.has(modelId)) continue;
    seen.add(modelId);
    const supportedReasoningEfforts = Array.isArray(
      obj.supportedReasoningEfforts,
    )
      ? obj.supportedReasoningEfforts
          .filter((v): v is string => typeof v === "string" && v.trim() !== "")
          .map((v) => v.trim())
      : undefined;
    const defaultReasoningEffort =
      typeof obj.defaultReasoningEffort === "string" &&
      obj.defaultReasoningEffort.trim()
        ? obj.defaultReasoningEffort.trim()
        : undefined;
    models.push({
      modelId,
      name: name || modelId,
      ...(supportedReasoningEfforts && supportedReasoningEfforts.length > 0
        ? { supportedReasoningEfforts }
        : {}),
      ...(defaultReasoningEffort ? { defaultReasoningEffort } : {}),
    });
  }
  return models;
}

function readCachedCodexEnvironment(): AntigravityEnvironmentSnapshot | null {
  if (typeof Zotero === "undefined") return null;
  try {
    const raw = String(getPref("codexCachedEnv") || "").trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;
    const binaryPath =
      typeof parsed.binaryPath === "string" ? parsed.binaryPath.trim() : "";
    const models = normalizeCachedModels(parsed.models);
    const checkedAt =
      typeof parsed.checkedAt === "number" &&
      Number.isFinite(parsed.checkedAt) &&
      parsed.checkedAt > 0
        ? parsed.checkedAt
        : 0;
    if (!binaryPath || models.length === 0 || checkedAt <= 0) {
      return null;
    }
    const version =
      typeof parsed.version === "string" && parsed.version.trim()
        ? parsed.version.trim()
        : null;
    const tierName =
      typeof parsed.tierName === "string" && parsed.tierName.trim()
        ? parsed.tierName.trim()
        : null;
    const preferredModelId = String(getPref("codexModel") || "").trim();
    const cachedActiveModelId =
      typeof parsed.activeModelId === "string"
        ? parsed.activeModelId.trim()
        : "";
    const activeModelId =
      preferredModelId && models.some((m) => m.modelId === preferredModelId)
        ? preferredModelId
        : cachedActiveModelId &&
            models.some((m) => m.modelId === cachedActiveModelId)
          ? cachedActiveModelId
          : models[0].modelId;

    return {
      status: "ready",
      binaryPath,
      version,
      models,
      activeModelId,
      tierName,
      checkedAt,
    };
  } catch {
    return null;
  }
}

function persistCodexEnvironment(
  snapshot: AntigravityEnvironmentSnapshot,
): void {
  if (typeof Zotero === "undefined") return;
  try {
    if (
      snapshot.status === "ready" &&
      snapshot.binaryPath &&
      snapshot.models.length > 0 &&
      snapshot.checkedAt > 0
    ) {
      setPref(
        "codexCachedEnv",
        JSON.stringify({
          binaryPath: snapshot.binaryPath,
          version: snapshot.version,
          models: snapshot.models,
          activeModelId: snapshot.activeModelId,
          tierName: snapshot.tierName,
          checkedAt: snapshot.checkedAt,
        }),
      );
    } else if (
      snapshot.status === "not_installed" ||
      snapshot.status === "need_login"
    ) {
      clearPref("codexCachedEnv");
    }
  } catch {
    // Ignore pref write failures.
  }
}

function promptNativePermissionDialog(
  request: AntigravityPermissionRequest,
): AntigravityPermissionDecision {
  const allowDecision = pickAntigravityPermissionOption(
    request,
    "allow",
    "once",
  );
  const denyDecision = pickAntigravityPermissionOption(request, "deny", "once");

  if (typeof Services === "undefined" || !Services.prompt?.confirmEx) {
    return denyDecision;
  }

  const title = getString("chat-codex-permission-title");
  const toolTitle =
    request.toolCall?.title || request.toolCall?.kind || "Tool execution";
  const inputPreview = formatAntigravityToolArgs(
    request.toolCall?.rawInput,
    toolTitle,
  );
  const body = inputPreview ? `${toolTitle}\n\n${inputPreview}` : toolTitle;

  const pos0 = Services.prompt.BUTTON_POS_0 ?? 1;
  const pos1 = Services.prompt.BUTTON_POS_1 ?? 256;
  const titleIsString = Services.prompt.BUTTON_TITLE_IS_STRING ?? 127;
  const pos1Default = Services.prompt.BUTTON_POS_1_DEFAULT ?? 16777216;
  const flags = pos0 * titleIsString + pos1 * titleIsString + pos1Default;

  const win = (typeof Zotero !== "undefined"
    ? Zotero.getMainWindow()
    : null) as unknown as mozIDOMWindowProxy;
  const buttonIndex = Services.prompt.confirmEx(
    win,
    title,
    body,
    flags,
    getString("chat-antigravity-permission-allow"),
    getString("chat-antigravity-permission-deny"),
    "",
    "",
    { value: false },
  );

  return buttonIndex === 0 ? allowDecision : denyDecision;
}

class CodexService {
  private snapshot: AntigravityEnvironmentSnapshot =
    readCachedCodexEnvironment() ?? {
      status: "checking",
      binaryPath: null,
      version: null,
      models: [],
      activeModelId: "",
      tierName: null,
      checkedAt: 0,
    };
  private snapshotListeners = new Set<SnapshotListener>();
  private modeListeners = new Set<ModeListener>();
  private appServerClient: CodexAppServerClient | null = null;
  private appServerBinaryPath: string | null = null;
  private appServerMcpEnabled: boolean | null = null;
  private mcpServer: ZoteroMcpHttpServer | null = null;
  private readonly sessionBindings = new Map<
    string,
    {
      threadId: string;
      workspaceDir: string;
      modelId: string;
      syncedHistory: SyncedHistoryEntry[];
    }
  >();
  private readonly sessionUsage = new Map<
    string,
    { used: number; size: number }
  >();
  private activeInstallAbort: ManagedAbortController | null = null;
  private refreshPromise: Promise<AntigravityEnvironmentSnapshot> | null = null;
  private refreshCustomBinaryPath = "";
  private fastVerifyPromise: Promise<AntigravityEnvironmentSnapshot> | null =
    null;
  private sessionVerified = false;
  private unsubAntigravityMode: (() => void) | null = null;

  constructor() {
    // Keep Codex mode listeners synced whenever AntigravityService changes chatEngineMode.
    this.unsubAntigravityMode = getAntigravityService().subscribeMode(
      (mode) => {
        this.notifyLocalModeListeners(mode);
      },
    );
  }

  getEngineMode(): ChatEngineMode {
    return getAntigravityService().getEngineMode();
  }

  isCodexModeEnabled(): boolean {
    return this.getEngineMode() === "codex";
  }

  setEngineMode(mode: ChatEngineMode): void {
    getAntigravityService().setEngineMode(mode);
  }

  subscribeSnapshot(listener: SnapshotListener): () => void {
    this.snapshotListeners.add(listener);
    return () => this.snapshotListeners.delete(listener);
  }

  subscribeMode(listener: ModeListener): () => void {
    this.modeListeners.add(listener);
    return () => this.modeListeners.delete(listener);
  }

  private notifyLocalModeListeners(mode: ChatEngineMode): void {
    for (const listener of this.modeListeners) {
      try {
        listener(mode);
      } catch {
        // Ignore listener errors.
      }
    }
  }

  getSnapshot(): AntigravityEnvironmentSnapshot {
    return this.snapshot;
  }

  getSelectedModelId(): string {
    try {
      const prefModel = String(getPref("codexModel") || "").trim();
      if (prefModel) return prefModel;
    } catch {
      // Ignore.
    }
    return (
      this.snapshot.activeModelId || this.snapshot.models[0]?.modelId || ""
    );
  }

  setSelectedModelId(modelId: string): void {
    const trimmed = modelId.trim();
    try {
      setPref("codexModel", trimmed);
    } catch {
      // Ignore.
    }
    const next: AntigravityEnvironmentSnapshot = {
      ...this.snapshot,
      activeModelId: trimmed,
    };
    persistCodexEnvironment(next);
    this.updateSnapshot(next);
  }

  getSupportedReasoningEfforts(modelId?: string): string[] {
    const targetId = (modelId ?? this.getSelectedModelId()).trim();
    const matched = this.snapshot.models.find((m) => m.modelId === targetId);
    if (matched?.supportedReasoningEfforts?.length) {
      return [...matched.supportedReasoningEfforts];
    }
    const fallbackWithEfforts = this.snapshot.models.find(
      (m) => m.supportedReasoningEfforts?.length,
    );
    if (fallbackWithEfforts?.supportedReasoningEfforts?.length) {
      return [...fallbackWithEfforts.supportedReasoningEfforts];
    }
    return [...DEFAULT_CODEX_REASONING_EFFORTS];
  }

  getSelectedReasoningEffort(): string {
    try {
      return String(getPref("codexReasoningEffort") || "").trim();
    } catch {
      return "";
    }
  }

  getEffectiveReasoningEffort(modelId?: string): string {
    const selected = this.getSelectedReasoningEffort();
    if (!selected) return "";
    const supported = this.getSupportedReasoningEfforts(modelId);
    return supported.includes(selected) ? selected : "";
  }

  setSelectedReasoningEffort(effort: string): void {
    const trimmed = effort.trim();
    try {
      setPref("codexReasoningEffort", trimmed);
    } catch {
      // Ignore.
    }
    this.updateSnapshot({ ...this.snapshot });
  }

  getInstallCommand(): string {
    return getCodexOfficialInstallCommand();
  }

  async refreshEnvironment(
    options: { force?: boolean; silent?: boolean } = {},
  ): Promise<AntigravityEnvironmentSnapshot> {
    const customBinaryPath = getCodexCustomBinaryPath();
    if (this.refreshPromise) {
      if (!options.force || this.refreshCustomBinaryPath === customBinaryPath) {
        return this.refreshPromise;
      }
    }
    const silent = Boolean(options.silent);
    if (!silent) {
      this.updateSnapshot({
        ...this.snapshot,
        status: "checking",
        errorMessage: undefined,
      });
    }
    const run = detectCodexEnvironment({
      customBinaryPath,
      cachedBinaryPath: this.snapshot.binaryPath ?? undefined,
      onPartialSnapshot: silent
        ? undefined
        : (partial) => {
            if (this.refreshPromise !== run) return;
            this.updateSnapshot({
              ...this.snapshot,
              status: "checking",
              binaryPath: partial.binaryPath,
              version: partial.version ?? this.snapshot.version,
              errorMessage: undefined,
            });
          },
    })
      .then((next) => {
        if (this.refreshPromise !== run) {
          return this.snapshot;
        }
        this.replaceVerifiedSnapshot(next);
        return next;
      })
      .finally(() => {
        if (this.refreshPromise === run) {
          this.refreshPromise = null;
          this.refreshCustomBinaryPath = "";
        }
      });
    this.refreshPromise = run;
    this.refreshCustomBinaryPath = customBinaryPath;
    return run;
  }

  async ensureEnvironmentChecked(): Promise<AntigravityEnvironmentSnapshot> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }
    if (this.fastVerifyPromise) {
      return this.fastVerifyPromise;
    }
    if (this.sessionVerified && this.snapshot.status !== "checking") {
      return this.snapshot;
    }

    const hydratedReady =
      this.snapshot.status === "ready" &&
      Boolean(this.snapshot.binaryPath) &&
      this.snapshot.models.length > 0;
    if (hydratedReady) {
      const baseline = this.snapshot;
      const verify = fastVerifyCodexEnvironment(baseline)
        .then(({ snapshot: verified, needsBackgroundRefresh }) => {
          if (this.fastVerifyPromise !== verify) {
            return this.snapshot;
          }
          if (verified.status === "checking") {
            return this.refreshEnvironment({ force: true });
          }
          this.replaceVerifiedSnapshot(verified);
          if (verified.status === "ready" && needsBackgroundRefresh) {
            void this.refreshEnvironment({ force: true, silent: true }).catch(
              () => undefined,
            );
          }
          return verified;
        })
        .finally(() => {
          if (this.fastVerifyPromise === verify) {
            this.fastVerifyPromise = null;
          }
        });
      this.fastVerifyPromise = verify;
      return verify;
    }

    return this.refreshEnvironment({ force: true });
  }

  cancelActiveSetupOperation(): void {
    this.activeInstallAbort?.abort();
    this.activeInstallAbort = null;
  }

  async installCli(onLog?: (line: string) => void): Promise<{
    success: boolean;
    snapshot: AntigravityEnvironmentSnapshot;
    errorMessage?: string;
  }> {
    this.cancelActiveSetupOperation();
    const controller = createAbortController();
    this.activeInstallAbort = controller;
    try {
      const result = await installOfficialCodexCli({
        onLog,
        abortSignal: controller.signal,
      });
      this.replaceVerifiedSnapshot(result.snapshot);
      return result;
    } finally {
      if (this.activeInstallAbort === controller) {
        this.activeInstallAbort = null;
      }
    }
  }

  async loginCli(options: {
    onLog?: (line: string) => void;
    onAuthUrl?: (url: string) => void;
  }): Promise<{
    success: boolean;
    snapshot: AntigravityEnvironmentSnapshot;
    errorMessage?: string;
  }> {
    const env = await this.ensureEnvironmentChecked();
    if (!env.binaryPath) {
      return {
        success: false,
        snapshot: env,
        errorMessage: "Codex CLI is not installed.",
      };
    }
    this.cancelActiveSetupOperation();
    const controller = createAbortController();
    this.activeInstallAbort = controller;
    try {
      const result = await loginOfficialCodexCli({
        binaryPath: env.binaryPath,
        onLog: options.onLog,
        onAuthUrl: (url) => {
          options.onAuthUrl?.(url);
          try {
            Zotero.launchURL(url);
          } catch {
            // CLI itself may open the browser.
          }
        },
        abortSignal: controller.signal,
      });
      this.replaceVerifiedSnapshot(result.snapshot);
      return result;
    } finally {
      if (this.activeInstallAbort === controller) {
        this.activeInstallAbort = null;
      }
    }
  }

  async updateCli(onLog?: (line: string) => void): Promise<{
    success: boolean;
    snapshot: AntigravityEnvironmentSnapshot;
    alreadyLatest?: boolean;
    previousVersion?: string | null;
    errorMessage?: string;
  }> {
    const env = this.snapshot.binaryPath
      ? this.snapshot
      : await this.ensureEnvironmentChecked();
    if (!env.binaryPath) {
      return {
        success: false,
        snapshot: env,
        errorMessage: "Codex CLI is not installed.",
      };
    }
    this.cancelActiveSetupOperation();
    const controller = createAbortController();
    this.activeInstallAbort = controller;
    try {
      const result = await updateOfficialCodexCli({
        binaryPath: env.binaryPath,
        currentSnapshot: env,
        onLog,
        abortSignal: controller.signal,
      });
      this.replaceVerifiedSnapshot(result.snapshot);
      return result;
    } finally {
      if (this.activeInstallAbort === controller) {
        this.activeInstallAbort = null;
      }
    }
  }

  getSessionUsage(sessionId: string): { used: number; size: number } | null {
    return this.sessionUsage.get(sessionId) ?? null;
  }

  async clearSession(sessionId: string): Promise<void> {
    this.sessionBindings.delete(sessionId);
    this.sessionUsage.delete(sessionId);
    await removeAntigravityWorkspace(`codex-${sessionId}`);
  }

  markSessionHistorySynced(
    sessionId: string,
    messages: readonly ChatMessage[],
  ): void {
    const binding = this.sessionBindings.get(sessionId);
    if (!binding) return;
    binding.syncedHistory = buildExternalAgentHistoryFingerprints(
      extractExternalAgentHistory(messages),
    );
  }

  async runTurn(
    request: CodexRunTurnRequest,
    callbacks: AntigravityTurnCallbacks = {},
  ): Promise<AntigravityPromptResult> {
    const throwIfAborted = () => {
      if (request.abortSignal?.aborted) {
        const abortError = new Error("Request aborted");
        abortError.name = "AbortError";
        throw abortError;
      }
    };

    throwIfAborted();
    let env = await this.ensureEnvironmentChecked();
    throwIfAborted();
    if (env.status !== "ready" || !env.binaryPath) {
      env = await this.refreshEnvironment({ force: true });
      throwIfAborted();
      if (env.status !== "ready" || !env.binaryPath) {
        throw new Error(getString("chat-codex-not-ready"));
      }
    }

    const binaryPath = env.binaryPath;
    const sandboxEnabled = getPref("codexSandbox") !== false;
    const mcpEnabled = getPref("codexEnableZoteroMcp") !== false;

    const itemKey =
      request.item && request.item.id !== 0 ? request.item.key : null;
    const libraryID =
      request.item && request.item.id !== 0
        ? Number.isSafeInteger(request.item.libraryID)
          ? request.item.libraryID
          : Zotero.Libraries.userLibraryID
        : null;

    let mcpConfig: CodexMcpServerConfig | undefined;
    if (mcpEnabled) {
      if (!this.mcpServer) {
        this.mcpServer = new ZoteroMcpHttpServer();
      }
      this.mcpServer.setActiveContext({ itemKey, libraryID });
      const endpoint = this.mcpServer.start();
      mcpConfig = {
        name: "zotero-papermind",
        url: endpoint.url,
        bearerToken: endpoint.token,
      };
    }

    const workspaceDir = await prepareAntigravityWorkspace({
      sessionId: `codex-${request.sessionId}`,
      item: request.item,
      mcpEnabled,
    });

    const handleAuthError = (error: unknown): never => {
      const message = error instanceof Error ? error.message : String(error);
      if (
        this.snapshot.binaryPath === binaryPath &&
        isCodexAuthRequiredError(message)
      ) {
        this.sessionBindings.clear();
        if (this.appServerClient && this.appServerBinaryPath === binaryPath) {
          const client = this.appServerClient;
          this.appServerClient = null;
          void client.dispose().catch(() => undefined);
        }
        this.replaceVerifiedSnapshot({
          ...this.snapshot,
          status: "need_login",
          models: [],
          tierName: null,
          errorMessage: undefined,
          checkedAt: Date.now(),
        });
      }
      throw error;
    };

    const client = await this.ensureAppServerClient(
      binaryPath,
      mcpEnabled,
      mcpConfig,
    ).catch(handleAuthError);

    const desiredModel = (
      request.modelId ||
      this.getSelectedModelId() ||
      ""
    ).trim();

    const priorHistory = extractExternalAgentHistory(request.historyMessages);
    let binding = this.sessionBindings.get(request.sessionId);
    const syncPlan = planExternalAgentHistorySync(
      binding?.syncedHistory,
      priorHistory,
    );
    if (binding && syncPlan.resetSession) {
      this.sessionBindings.delete(request.sessionId);
      binding = undefined;
    }
    if (!binding) {
      const threadInfo = await client
        .createThread({
          cwd: workspaceDir,
          model: desiredModel || undefined,
          sandbox: sandboxEnabled ? "workspace-write" : "danger-full-access",
          approvalPolicy: "on-request",
          developerInstructions: CODEX_DEVELOPER_INSTRUCTIONS,
        })
        .catch(handleAuthError);
      binding = {
        threadId: threadInfo.threadId,
        workspaceDir,
        modelId: threadInfo.model || desiredModel,
        syncedHistory: [],
      };
      this.sessionBindings.set(request.sessionId, binding);
    }

    const promptBlocks: AntigravityPromptBlock[] = [];
    let activePaperHeader: string | undefined;
    if (itemKey) {
      let itemTitle = "";
      try {
        itemTitle = String(
          request.item?.getField("title") ||
            request.item?.getDisplayTitle?.() ||
            "",
        );
      } catch {
        // Ignore.
      }
      activePaperHeader = `[Active Zotero Paper: "${itemTitle || itemKey}" | itemKey=${itemKey} | libraryID=${libraryID}]`;
    }
    promptBlocks.push({
      type: "text",
      text: buildExternalAgentPromptText({
        activePaperHeader,
        historyMessages: syncPlan.messagesToInject,
        historyIsDelta: syncPlan.isDelta,
        quotedMessages: request.quotedMessages,
        selectedText: request.selectedText,
        content: request.content,
      }),
    });

    if (request.images?.length) {
      for (const img of request.images) {
        if (img.data && img.mimeType) {
          promptBlocks.push({
            type: "image",
            data: img.data,
            mimeType: img.mimeType,
          });
        }
      }
    }

    const desiredEffort = (
      request.reasoningEffort ?? this.getEffectiveReasoningEffort(desiredModel)
    ).trim();

    const prompt = client.runTurn(binding.threadId, promptBlocks, {
      model: desiredModel || undefined,
      effort: desiredEffort || undefined,
      abortSignal: request.abortSignal,
      callbacks: {
        ...callbacks,
        onUsage: (usage) => {
          if (
            typeof usage.used === "number" &&
            typeof usage.size === "number" &&
            usage.size > 0
          ) {
            this.sessionUsage.set(request.sessionId, {
              used: Math.max(0, Math.round(usage.used)),
              size: Math.round(usage.size),
            });
          }
          callbacks.onUsage?.(usage);
        },
        onPermissionRequest: async (permReq) => {
          if (shouldAutoAllowAntigravityPermission(permReq)) {
            return pickAntigravityPermissionOption(permReq, "allow", "once");
          }
          if (callbacks.onPermissionRequest) {
            return callbacks.onPermissionRequest(permReq);
          }
          return promptNativePermissionDialog(permReq);
        },
      },
    });
    return prompt.catch(handleAuthError);
  }

  async destroy(): Promise<void> {
    this.unsubAntigravityMode?.();
    this.unsubAntigravityMode = null;
    this.refreshPromise = null;
    this.refreshCustomBinaryPath = "";
    this.fastVerifyPromise = null;
    this.cancelActiveSetupOperation();
    this.sessionBindings.clear();
    this.sessionUsage.clear();
    if (this.appServerClient) {
      await this.appServerClient.dispose();
      this.appServerClient = null;
    }
    if (this.mcpServer) {
      this.mcpServer.stop();
      this.mcpServer = null;
    }
  }

  private async ensureAppServerClient(
    binaryPath: string,
    mcpEnabled: boolean,
    mcpConfig?: CodexMcpServerConfig,
  ): Promise<CodexAppServerClient> {
    if (
      this.appServerClient &&
      this.appServerClient.isRunning() &&
      this.appServerBinaryPath === binaryPath &&
      this.appServerMcpEnabled === mcpEnabled
    ) {
      return this.appServerClient;
    }
    if (this.appServerClient) {
      await this.appServerClient.dispose();
      this.appServerClient = null;
    }
    this.sessionBindings.clear();
    const client = new CodexAppServerClient({
      binaryPath,
      mcpServer: mcpConfig,
      onLog: (line) => {
        if (typeof ztoolkit !== "undefined") {
          ztoolkit.log(line);
        }
      },
    });
    await client.start();
    this.appServerClient = client;
    this.appServerBinaryPath = binaryPath;
    this.appServerMcpEnabled = mcpEnabled;
    return client;
  }

  private replaceVerifiedSnapshot(next: AntigravityEnvironmentSnapshot): void {
    this.sessionVerified = true;
    persistCodexEnvironment(next);
    this.updateSnapshot(next);
  }

  private updateSnapshot(next: AntigravityEnvironmentSnapshot): void {
    this.snapshot = next;
    for (const listener of this.snapshotListeners) {
      try {
        listener(next);
      } catch {
        // Ignore listener errors.
      }
    }
  }
}

let singleton: CodexService | null = null;

export function getCodexService(): CodexService {
  if (!singleton) {
    singleton = new CodexService();
  }
  return singleton;
}

export async function destroyCodexService(): Promise<void> {
  if (singleton) {
    await singleton.destroy();
    singleton = null;
  }
}
