import { getPref, setPref } from "../../utils/prefs";
import { getString } from "../../utils/locale";
import type { ImageAttachment } from "../../types/chat";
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
import { detectAntigravityEnvironment } from "./AntigravityBinaryService";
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
  modelId?: string;
  abortSignal?: AbortSignal;
}

type SnapshotListener = (snapshot: AntigravityEnvironmentSnapshot) => void;
type ModeListener = (mode: ChatEngineMode) => void;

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
  private snapshot: AntigravityEnvironmentSnapshot = {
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
    { acpSessionId: string; workspaceDir: string; modelId: string }
  >();
  private readonly sessionUsage = new Map<
    string,
    { used: number; size: number }
  >();
  private activeInstallAbort: AbortController | null = null;
  private refreshPromise: Promise<AntigravityEnvironmentSnapshot> | null = null;

  getEngineMode(): ChatEngineMode {
    try {
      const value = String(getPref("chatEngineMode") || "api");
      return value === "antigravity" ? "antigravity" : "api";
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
      for (const listener of this.modeListeners) {
        try {
          listener(mode);
        } catch {
          // Ignore listener errors.
        }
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

  async refreshEnvironment(): Promise<AntigravityEnvironmentSnapshot> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }
    this.updateSnapshot({
      ...this.snapshot,
      status: "checking",
    });
    const run = detectAntigravityEnvironment()
      .then((next) => {
        this.updateSnapshot(next);
        return next;
      })
      .finally(() => {
        if (this.refreshPromise === run) {
          this.refreshPromise = null;
        }
      });
    this.refreshPromise = run;
    return run;
  }

  async ensureEnvironmentChecked(): Promise<AntigravityEnvironmentSnapshot> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }
    if (this.snapshot.checkedAt > 0 && this.snapshot.status !== "checking") {
      return this.snapshot;
    }
    return this.refreshEnvironment();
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
    const controller = new AbortController();
    this.activeInstallAbort = controller;
    try {
      const result = await installOfficialAntigravityCli({
        onLog,
        abortSignal: controller.signal,
      });
      this.updateSnapshot(result.snapshot);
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
    const controller = new AbortController();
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
      this.updateSnapshot(result.snapshot);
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
    const controller = new AbortController();
    this.activeInstallAbort = controller;
    try {
      const result = await updateOfficialAntigravityCli({
        binaryPath: env.binaryPath,
        onLog,
        abortSignal: controller.signal,
      });
      this.updateSnapshot(result.snapshot);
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
    const env = await this.ensureEnvironmentChecked();
    throwIfAborted();
    if (env.status !== "ready" || !env.binaryPath) {
      const refreshed = await this.refreshEnvironment();
      throwIfAborted();
      if (refreshed.status !== "ready" || !refreshed.binaryPath) {
        throw new Error(getString("chat-antigravity-not-ready"));
      }
    }

    const binaryPath = this.snapshot.binaryPath!;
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

    const client = await this.ensureAcpClient(binaryPath, sandbox);
    let binding = this.sessionBindings.get(request.sessionId);
    if (!binding) {
      const sessionInfo = await client.createSession({
        cwd: workspaceDir,
        mcpServers,
        systemPromptAppend: PAPERMIND_SYSTEM_PROMPT_APPEND,
      });
      if (sessionInfo.models.length > 0 || sessionInfo.tierName) {
        this.updateSnapshot({
          ...this.snapshot,
          models:
            sessionInfo.models.length > 0
              ? sessionInfo.models
              : this.snapshot.models,
          tierName: sessionInfo.tierName ?? this.snapshot.tierName,
        });
      }
      binding = {
        acpSessionId: sessionInfo.sessionId,
        workspaceDir,
        modelId: sessionInfo.currentModelId || "",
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
    const promptLines: string[] = [];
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
      promptLines.push(
        `[Active Zotero Paper: "${itemTitle || itemKey}" | itemKey=${itemKey} | libraryID=${libraryID}]`,
      );
    }
    if (request.selectedText?.trim()) {
      promptLines.push(
        `[Selected excerpt from PDF]\n${request.selectedText.trim()}`,
      );
    }
    promptLines.push(request.content);
    promptBlocks.push({ type: "text", text: promptLines.join("\n\n") });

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

    return client.prompt(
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
  }

  async destroy(): Promise<void> {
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
