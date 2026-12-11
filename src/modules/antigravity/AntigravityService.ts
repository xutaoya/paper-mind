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
} from "./ExternalAgentPromptContext";
import type {
  AntigravityEnvironmentSnapshot,
  AntigravityHttpMcpServerConfig,
  AntigravityPermissionDecision,
  AntigravityPermissionRequest,
  AntigravityPromptBlock,
  AntigravityPromptResult,
  AntigravityTurnCallbacks,
  ChatEngineMode,
} from "./AntigravityTypes";
import {
  detectAntigravityEnvironment,
  fastVerifyAntigravityEnvironment,
  getAntigravityCustomBinaryPath,
  isAuthRequiredError,
} from "./AntigravityBinaryService";
import {
  getOfficialInstallCommand,
  installOfficialAntigravityCli,
  loginOfficialAntigravityCli,
  updateOfficialAntigravityCli,
} from "./AntigravityInstaller";
import { AntigravityAcpClient } from "./AntigravityAcpClient";
import { ZoteroMcpHttpServer } from "./ZoteroMcpHttpServer";
import {
  prepareAntigravityWorkspace,
  removeAntigravityWorkspace,
} from "./AntigravityWorkspaceBuilder";

import {
  buildAntigravityToolCallTag,
  formatAntigravityToolArgs,
  pickAntigravityPermissionOption,
  shouldAutoAllowAntigravityPermission,
} from "./AntigravityFormatting";

export { buildAntigravityToolCallTag };

export interface AntigravityRunTurnRequest {
  sessionId: string;
  content: string;
  item?: Zotero.Item | null;
  images?: ImageAttachment[];
  selectedText?: string;
  quotedMessages?: QuotedMessageRef[];
  historyMessages?: ChatMessage[];
  modelId?: string;
  abortSignal?: AbortSignal;
}

type SnapshotListener = (snapshot: AntigravityEnvironmentSnapshot) => void;
type ModeListener = (mode: ChatEngineMode) => void;

function readCachedEnvironment(): AntigravityEnvironmentSnapshot | null {
  try {
    const raw = getPref("antigravityCachedEnv");
    if (typeof raw !== "string" || !raw) return null;
    const cached = JSON.parse(
      raw,
    ) as Partial<AntigravityEnvironmentSnapshot> | null;
    if (
      !cached ||
      typeof cached.binaryPath !== "string" ||
      !cached.binaryPath.trim() ||
      (typeof cached.version !== "string" && cached.version !== null) ||
      !Array.isArray(cached.models) ||
      cached.models.length === 0 ||
      !cached.models.every(
        (model) =>
          model &&
          typeof model.modelId === "string" &&
          model.modelId.trim() &&
          typeof model.name === "string" &&
          model.name.trim(),
      ) ||
      typeof cached.activeModelId !== "string" ||
      (typeof cached.tierName !== "string" && cached.tierName !== null) ||
      typeof cached.checkedAt !== "number" ||
      !Number.isSafeInteger(cached.checkedAt) ||
      cached.checkedAt <= 0 ||
      cached.checkedAt > Date.now()
    ) {
      return null;
    }
    const { binaryPath, version, models, activeModelId, tierName, checkedAt } =
      cached;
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

function persistEnvironment(snapshot: AntigravityEnvironmentSnapshot): void {
  const {
    status,
    binaryPath,
    version,
    models,
    activeModelId,
    tierName,
    checkedAt,
  } = snapshot;
  try {
    if (status === "ready" && binaryPath && models.length > 0) {
      setPref(
        "antigravityCachedEnv",
        JSON.stringify({
          binaryPath,
          version,
          models,
          activeModelId,
          tierName,
          checkedAt,
        }),
      );
    } else if (status === "not_installed" || status === "need_login") {
      clearPref("antigravityCachedEnv");
    }
  } catch {
    // The in-memory environment is still usable if preferences are unavailable.
  }
}

const PAPERMIND_SYSTEM_PROMPT_APPEND = [
  "You are running inside PaperMind for Zotero in Antigravity Mode.",
  "When the user asks about the currently open paper or their Zotero library, always inspect real content via the connected `zotero-papermind` MCP tools (e.g., `get_paper_metadata`, `get_outline`, `list_sections`, `get_paper_section`, `get_pages`, `get_full_text`, `search_paper_content`, `get_annotations`, `search_items`, `search_fulltext`) before answering. Read `CURRENT_PAPER.md` in the workspace if you need the active paper's `itemKey` or metadata.",
  "Do NOT use shell/terminal commands (such as `ls`, `find`, `cat`, `file`, or `pdftotext`) to locate or inspect Zotero PDF files on disk — the `zotero-papermind` MCP tools already provide extracted paper text, outlines, pages, and MinerU cache directly.",
  "Answer in the user's language, clearly separating findings reported in the source from your own inferences. Never fabricate citations, page numbers, numbers, or item keys.",
  "Interactive PaperMind rendering conventions:",
  "1) Page jump links: when citing a specific page or figure/table from the PDF, include the 1-based page number inline in parentheses like `(p. 5)` or `(第 5 页)` so PaperMind can jump directly to that page.",
  '2) Source cards: when synthesizing multiple papers, notes, annotations, or web sources, you may summarize brief grounded bullets inside `<source-group label="Title" type="paper|item|note|annotation|web" key="ITEMKEY" page="5">...</source-group>` (using only exact keys/URLs/pages returned by tools). Keep long explanations and paper walkthroughs in regular Markdown outside `<source-group>`.',
  "3) Math & equation hover preview: write inline math with `$...$` and display equations on their own lines with `$$...$$`; preserve equation numbers using `\\tag{...}` and reference them as `式 (1)` or `Eq. (1)` so PaperMind enables hover equation previews.",
].join("\n");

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

  const allowOption = request.options.find(
    (opt) =>
      allowDecision.outcome === "selected" &&
      opt.optionId === allowDecision.optionId,
  );
  const denyOption = request.options.find(
    (opt) =>
      denyDecision.outcome === "selected" &&
      opt.optionId === denyDecision.optionId,
  );

  const title = getString("chat-antigravity-permission-title");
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
    allowOption?.name || getString("chat-antigravity-permission-allow"),
    denyOption?.name || getString("chat-antigravity-permission-deny"),
    "",
    "",
    { value: false },
  );

  return buttonIndex === 0 ? allowDecision : denyDecision;
}

class AntigravityService {
  private snapshot: AntigravityEnvironmentSnapshot =
    readCachedEnvironment() ?? {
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
  private acpClient: AntigravityAcpClient | null = null;
  private acpClientBinaryPath: string | null = null;
  private acpClientSandbox: boolean | null = null;
  private mcpServer: ZoteroMcpHttpServer | null = null;
  private readonly sessionBindings = new Map<
    string,
    {
      acpSessionId: string;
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

  getEngineMode(): ChatEngineMode {
    try {
      const value = String(getPref("chatEngineMode") || "api");
      if (value === "antigravity" || value === "codex") return value;
      return "api";
    } catch {
      return "api";
    }
  }

  isAntigravityModeEnabled(): boolean {
    return this.getEngineMode() === "antigravity";
  }

  setEngineMode(mode: ChatEngineMode): void {
    const previous = this.getEngineMode();
    try {
      setPref("chatEngineMode", mode);
    } catch {
      // Ignore pref write failures in tests.
    }
    if (previous !== mode) {
      this.notifyModeListeners(mode);
    }
  }

  notifyModeListeners(mode: ChatEngineMode): void {
    for (const listener of this.modeListeners) {
      try {
        listener(mode);
      } catch {
        // Ignore listener errors.
      }
    }
  }

  subscribeSnapshot(listener: SnapshotListener): () => void {
    this.snapshotListeners.add(listener);
    return () => this.snapshotListeners.delete(listener);
  }

  subscribeMode(listener: ModeListener): () => void {
    this.modeListeners.add(listener);
    return () => this.modeListeners.delete(listener);
  }

  getSnapshot(): AntigravityEnvironmentSnapshot {
    return this.snapshot;
  }

  getSelectedModelId(): string {
    try {
      const prefModel = String(getPref("antigravityModel") || "").trim();
      if (prefModel) return prefModel;
    } catch {
      // Ignore.
    }
    return (
      this.snapshot.activeModelId || this.snapshot.models[0]?.modelId || ""
    );
  }

  setSelectedModelId(modelId: string): void {
    try {
      setPref("antigravityModel", modelId.trim());
    } catch {
      // Ignore.
    }
    this.updateSnapshot({
      ...this.snapshot,
      activeModelId: modelId.trim(),
    });
  }

  getInstallCommand(): string {
    return getOfficialInstallCommand();
  }

  async refreshEnvironment(
    options: { force?: boolean; silent?: boolean } = {},
  ): Promise<AntigravityEnvironmentSnapshot> {
    const customBinaryPath = getAntigravityCustomBinaryPath();
    if (
      this.refreshPromise &&
      this.refreshCustomBinaryPath === customBinaryPath
    ) {
      return this.refreshPromise;
    }
    this.fastVerifyPromise = null;
    const cachedBinaryPath =
      options.force && !options.silent
        ? undefined
        : (this.snapshot.binaryPath ?? undefined);
    const run: Promise<AntigravityEnvironmentSnapshot> =
      detectAntigravityEnvironment({
        customBinaryPath,
        cachedBinaryPath,
        onPartialSnapshot: options.silent
          ? undefined
          : ({ binaryPath, version }) => {
              if (this.refreshPromise === run) {
                this.updateSnapshot({
                  ...this.snapshot,
                  binaryPath,
                  version,
                  tierName:
                    binaryPath === this.snapshot.binaryPath
                      ? this.snapshot.tierName
                      : null,
                });
              }
            },
      }).then((next) => {
        if (this.refreshPromise !== run) {
          return this.refreshPromise ?? this.snapshot;
        }
        this.refreshPromise = null;
        if (
          next.status === "ready" &&
          this.snapshot.binaryPath === next.binaryPath
        ) {
          next = { ...next, tierName: next.tierName ?? this.snapshot.tierName };
        }
        this.applyVerifiedSnapshot(next);
        return next;
      });
    this.refreshPromise = run;
    this.refreshCustomBinaryPath = customBinaryPath;
    if (!options.silent) {
      this.updateSnapshot({ ...this.snapshot, status: "checking" });
    }
    return run;
  }

  async ensureEnvironmentChecked(): Promise<AntigravityEnvironmentSnapshot> {
    const cached = this.snapshot;
    if (this.sessionVerified && cached.status !== "checking") {
      return cached;
    }
    if (this.refreshPromise) return this.refreshPromise;
    if (this.fastVerifyPromise) return this.fastVerifyPromise;
    if (
      cached.status !== "ready" ||
      !cached.binaryPath ||
      cached.models.length === 0
    ) {
      return this.refreshEnvironment({ force: true });
    }

    const run = fastVerifyAntigravityEnvironment(cached).then(
      ({ snapshot, needsBackgroundRefresh }) => {
        if (this.fastVerifyPromise !== run) {
          return this.refreshPromise ?? this.snapshot;
        }
        this.fastVerifyPromise = null;
        if (snapshot.status === "checking") {
          return this.refreshEnvironment({ force: true });
        }
        // Keep the persisted model list tied to the version that was fully probed.
        const shouldPersist =
          snapshot.status === "not_installed" ||
          (!needsBackgroundRefresh &&
            snapshot.activeModelId !== cached.activeModelId);
        this.applyVerifiedSnapshot(snapshot, shouldPersist);
        if (needsBackgroundRefresh) {
          void this.refreshEnvironment({ force: true, silent: true });
        }
        return snapshot;
      },
    );
    this.fastVerifyPromise = run;
    return run;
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
      const result = await installOfficialAntigravityCli({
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
        errorMessage: "Antigravity CLI is not installed.",
      };
    }
    this.cancelActiveSetupOperation();
    const controller = createAbortController();
    this.activeInstallAbort = controller;
    try {
      const result = await loginOfficialAntigravityCli({
        binaryPath: env.binaryPath,
        onLog: options.onLog,
        onAuthUrl: (url) => {
          options.onAuthUrl?.(url);
          try {
            Zotero.launchURL(url);
          } catch {
            // CLI itself may already open the browser.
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
        errorMessage: "Antigravity CLI is not installed.",
      };
    }
    this.cancelActiveSetupOperation();
    const controller = createAbortController();
    this.activeInstallAbort = controller;
    try {
      const result = await updateOfficialAntigravityCli({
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
    await removeAntigravityWorkspace(sessionId);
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
    request: AntigravityRunTurnRequest,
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
        throw new Error(getString("chat-antigravity-not-ready"));
      }
    }

    const binaryPath = env.binaryPath;
    const sandbox = getPref("antigravitySandbox") !== false;
    const mcpEnabled = getPref("antigravityEnableZoteroMcp") !== false;

    const itemKey =
      request.item && request.item.id !== 0 ? request.item.key : null;
    const libraryID =
      request.item && request.item.id !== 0
        ? Number.isSafeInteger(request.item.libraryID)
          ? request.item.libraryID
          : Zotero.Libraries.userLibraryID
        : null;

    let mcpServers: AntigravityHttpMcpServerConfig[] = [];
    if (mcpEnabled) {
      if (!this.mcpServer) {
        this.mcpServer = new ZoteroMcpHttpServer();
      }
      this.mcpServer.setActiveContext({ itemKey, libraryID });
      const endpoint = this.mcpServer.start();
      mcpServers = [
        {
          type: "http",
          name: "zotero-papermind",
          url: endpoint.url,
          headers: [
            { name: "Authorization", value: `Bearer ${endpoint.token}` },
          ],
        },
      ];
    }

    const workspaceDir = await prepareAntigravityWorkspace({
      sessionId: request.sessionId,
      item: request.item,
      mcpEnabled,
    });

    const handleAuthError = (error: unknown): never => {
      const message = error instanceof Error ? error.message : String(error);
      if (
        this.snapshot.binaryPath === binaryPath &&
        isAuthRequiredError(message)
      ) {
        this.sessionBindings.clear();
        if (this.acpClient && this.acpClientBinaryPath === binaryPath) {
          const client = this.acpClient;
          this.acpClient = null;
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
    const client = await this.ensureAcpClient(binaryPath, sandbox).catch(
      handleAuthError,
    );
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
      const sessionInfo = await client
        .createSession({
          cwd: workspaceDir,
          mcpServers,
          systemPromptAppend: PAPERMIND_SYSTEM_PROMPT_APPEND,
        })
        .catch(handleAuthError);
      const current = this.snapshot;
      if (current.status === "ready" && current.binaryPath === binaryPath) {
        if (sessionInfo.models.length > 0) {
          const preferredModelId = this.getSelectedModelId();
          const models = sessionInfo.models;
          this.replaceVerifiedSnapshot({
            ...current,
            models,
            activeModelId: models.some(
              (model) => model.modelId === preferredModelId,
            )
              ? preferredModelId
              : sessionInfo.currentModelId || models[0].modelId,
            tierName: sessionInfo.tierName ?? current.tierName,
            checkedAt: Date.now(),
          });
        } else if (sessionInfo.tierName) {
          const next = { ...current, tierName: sessionInfo.tierName };
          // A tier-only response leaves model freshness and version unchanged on disk.
          const cached = readCachedEnvironment();
          persistEnvironment(
            cached?.binaryPath === binaryPath &&
              cached.checkedAt === current.checkedAt
              ? { ...cached, tierName: next.tierName }
              : next,
          );
          this.updateSnapshot(next);
        }
      }
      binding = {
        acpSessionId: sessionInfo.sessionId,
        workspaceDir,
        modelId: sessionInfo.currentModelId || "",
        syncedHistory: [],
      };
      this.sessionBindings.set(request.sessionId, binding);
    }

    const desiredModel = (
      request.modelId ||
      this.getSelectedModelId() ||
      ""
    ).trim();
    if (desiredModel && binding.modelId !== desiredModel) {
      try {
        await client.setModel(binding.acpSessionId, desiredModel);
        binding.modelId = desiredModel;
      } catch (error) {
        ztoolkit.log("[Antigravity] Failed to set model:", desiredModel, error);
      }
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

    const prompt = client.prompt(
      binding.acpSessionId,
      promptBlocks,
      {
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
      request.abortSignal,
    );
    return prompt.catch(handleAuthError);
  }

  async destroy(): Promise<void> {
    this.invalidateEnvironmentChecks();
    this.cancelActiveSetupOperation();
    this.sessionBindings.clear();
    this.sessionUsage.clear();
    if (this.acpClient) {
      const client = this.acpClient;
      this.acpClient = null;
      this.acpClientBinaryPath = null;
      this.acpClientSandbox = null;
      await client.dispose();
    }
    if (this.mcpServer) {
      this.mcpServer.stop();
      this.mcpServer = null;
    }
  }

  private async ensureAcpClient(
    binaryPath: string,
    sandbox: boolean,
  ): Promise<AntigravityAcpClient> {
    if (
      this.acpClient &&
      this.acpClient.isRunning() &&
      this.acpClientBinaryPath === binaryPath &&
      this.acpClientSandbox === sandbox
    ) {
      return this.acpClient;
    }

    if (this.acpClient) {
      await this.acpClient.dispose();
      this.sessionBindings.clear();
    }

    const client = new AntigravityAcpClient({
      binaryPath,
      sandbox,
      onLog: (line) => ztoolkit.log("[Antigravity ACP]", line),
    });
    await client.start();
    this.acpClient = client;
    this.acpClientBinaryPath = binaryPath;
    this.acpClientSandbox = sandbox;
    return client;
  }

  private invalidateEnvironmentChecks(): void {
    this.refreshPromise = null;
    this.fastVerifyPromise = null;
  }

  private replaceVerifiedSnapshot(next: AntigravityEnvironmentSnapshot): void {
    this.invalidateEnvironmentChecks();
    this.applyVerifiedSnapshot(next);
  }

  private applyVerifiedSnapshot(
    next: AntigravityEnvironmentSnapshot,
    persist = true,
  ): void {
    this.sessionVerified = true;
    if (persist) persistEnvironment(next);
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

let serviceInstance: AntigravityService | null = null;

export function getAntigravityService(): AntigravityService {
  if (!serviceInstance) {
    serviceInstance = new AntigravityService();
  }
  return serviceInstance;
}

export async function destroyAntigravityService(): Promise<void> {
  if (!serviceInstance) return;
  const instance = serviceInstance;
  serviceInstance = null;
  await instance.destroy();
}
