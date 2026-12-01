import { getPref, setPref } from "../../utils/prefs";
import { getString } from "../../utils/locale";
import {
  getAntigravityService,
  type AntigravityEnvironmentSnapshot,
} from "../antigravity";

const ANTIGRAVITY_PREFS_BOUND = Symbol("paperchat.antigravityPrefsBound");

function copyToClipboard(text: string): void {
  try {
    const classes = Components.classes as unknown as Record<
      string,
      { getService(iface: unknown): { copyString(str: string): void } }
    >;
    classes["@mozilla.org/widget/clipboardhelper;1"]
      ?.getService(Ci.nsIClipboardHelper)
      ?.copyString(text);
  } catch {
    void navigator.clipboard?.writeText(text);
  }
}

function renderStatus(
  doc: Document,
  snapshot: AntigravityEnvironmentSnapshot,
): void {
  const hero = doc.getElementById("pref-antigravity-hero");
  const badge = doc.getElementById("pref-antigravity-status-badge");
  const detail = doc.getElementById("pref-antigravity-status-detail");
  const metaStrip = doc.getElementById("pref-antigravity-meta-strip");
  const pathHint = doc.getElementById("pref-antigravity-detected-path");
  const modelCount = doc.getElementById("pref-antigravity-model-count");
  const installBox = doc.getElementById("pref-antigravity-install-box");
  const installBtn = doc.getElementById(
    "pref-antigravity-install-btn",
  ) as HTMLButtonElement | null;
  const loginBtn = doc.getElementById(
    "pref-antigravity-login-btn",
  ) as HTMLButtonElement | null;
  const updateBtn = doc.getElementById(
    "pref-antigravity-update-btn",
  ) as HTMLButtonElement | null;
  const modelList = doc.getElementById("pref-antigravity-model-select") as
    | (HTMLElement & {
        value?: string;
        selectedIndex?: number;
        removeAllItems?: () => void;
      })
    | null;
  const modelPopup = doc.getElementById("pref-antigravity-model-popup");

  const versionLabel = snapshot.version || "CLI";

  if (hero) {
    hero.dataset.status = snapshot.status;
  }

  if (badge) {
    badge.dataset.status = snapshot.status;
    switch (snapshot.status) {
      case "ready":
        badge.textContent = getString("pref-antigravity-status-badge-ready");
        break;
      case "need_login":
        badge.textContent = getString(
          "pref-antigravity-status-badge-need-login",
        );
        break;
      case "not_installed":
        badge.textContent = getString(
          "pref-antigravity-status-badge-not-installed",
        );
        break;
      case "error":
        badge.textContent = getString("pref-antigravity-status-badge-error");
        break;
      default:
        badge.textContent = getString("pref-antigravity-status-checking");
        break;
    }
  }

  if (detail) {
    switch (snapshot.status) {
      case "ready":
        detail.textContent = getString("pref-antigravity-status-detail-ready", {
          args: { version: versionLabel },
        });
        break;
      case "need_login":
        detail.textContent = getString(
          "pref-antigravity-status-detail-need-login",
          {
            args: { version: versionLabel },
          },
        );
        break;
      case "not_installed":
        detail.textContent = getString(
          "pref-antigravity-status-detail-not-installed",
        );
        break;
      case "error":
        detail.textContent =
          snapshot.errorMessage ||
          getString("pref-antigravity-status-badge-error");
        break;
      default:
        detail.textContent = getString(
          "pref-antigravity-status-detail-checking",
        );
        break;
    }
  }

  const hasDetectedBinary = Boolean(snapshot.binaryPath);
  if (metaStrip) {
    metaStrip.hidden = !hasDetectedBinary;
  }
  if (pathHint) {
    pathHint.textContent = snapshot.binaryPath || "";
    pathHint.setAttribute("title", snapshot.binaryPath || "");
  }
  if (modelCount) {
    modelCount.textContent =
      snapshot.models.length > 0
        ? getString("pref-antigravity-meta-models-count", {
            args: { count: snapshot.models.length },
          })
        : "—";
  }

  if (installBox) {
    installBox.hidden =
      snapshot.status !== "not_installed" && snapshot.status !== "error";
  }

  if (installBtn) {
    installBtn.hidden =
      snapshot.status !== "not_installed" && snapshot.status !== "error";
  }
  if (loginBtn) {
    loginBtn.hidden = snapshot.status !== "need_login";
  }
  if (updateBtn) {
    updateBtn.hidden =
      snapshot.status !== "ready" && snapshot.status !== "need_login";
  }

  if (modelList && modelPopup) {
    modelPopup.textContent = "";
    const selectedId = getAntigravityService().getSelectedModelId();

    const defaultItem = doc.createXULElement("menuitem");
    defaultItem.setAttribute(
      "label",
      getString("chat-antigravity-default-model"),
    );
    defaultItem.setAttribute("value", "");
    modelPopup.appendChild(defaultItem);

    for (const model of snapshot.models) {
      const item = doc.createXULElement("menuitem");
      item.setAttribute("label", model.name);
      item.setAttribute("value", model.modelId);
      modelPopup.appendChild(item);
    }

    modelList.value = selectedId || "";
  }
}

export async function registerAntigravityPrefsScripts(
  win: Window,
): Promise<void> {
  const doc = win.document;
  const service = getAntigravityService();

  const binaryInput = doc.getElementById(
    "pref-antigravity-binary-path",
  ) as HTMLInputElement | null;
  const clearPathBtn = doc.getElementById(
    "pref-antigravity-clear-path-btn",
  ) as HTMLButtonElement | null;
  const advancedDetails = doc.getElementById(
    "pref-antigravity-advanced",
  ) as HTMLDetailsElement | null;
  const sandboxCheckbox = doc.getElementById(
    "pref-antigravity-sandbox",
  ) as XUL.Checkbox | null;
  const mcpCheckbox = doc.getElementById(
    "pref-antigravity-enable-mcp",
  ) as XUL.Checkbox | null;
  const cmdCode = doc.getElementById("pref-antigravity-install-cmd");
  const copyCmdBtn = doc.getElementById(
    "pref-antigravity-copy-cmd-btn",
  ) as HTMLButtonElement | null;
  const logDrawer = doc.getElementById("pref-antigravity-log-drawer");
  const logBox = doc.getElementById("pref-antigravity-log-output");

  const syncClearPathVisibility = (): void => {
    if (!clearPathBtn || !binaryInput) return;
    clearPathBtn.hidden = binaryInput.value.trim().length === 0;
  };

  if (binaryInput) {
    const savedPath = String(getPref("antigravityBinaryPath") || "");
    binaryInput.value = savedPath;
    if (savedPath.trim().length > 0 && advancedDetails) {
      advancedDetails.open = true;
    }
    syncClearPathVisibility();
  }
  if (sandboxCheckbox) {
    sandboxCheckbox.checked = getPref("antigravitySandbox") !== false;
  }
  if (mcpCheckbox) {
    mcpCheckbox.checked = getPref("antigravityEnableZoteroMcp") !== false;
  }
  if (cmdCode) {
    cmdCode.textContent = service.getInstallCommand();
  }

  const logLines: string[] = [];
  const appendLog = (line: string): void => {
    logLines.push(line);
    if (logLines.length > 200) {
      logLines.splice(0, logLines.length - 200);
    }
    if (logDrawer) {
      logDrawer.hidden = false;
    }
    if (logBox) {
      logBox.textContent = logLines.join("\n");
      logBox.scrollTop = logBox.scrollHeight;
    }
  };

  const clearLogs = (): void => {
    logLines.length = 0;
    if (logBox) {
      logBox.textContent = "";
    }
    if (logDrawer) {
      logDrawer.hidden = true;
    }
  };

  const actionButtonIds = [
    "pref-antigravity-install-btn",
    "pref-antigravity-login-btn",
    "pref-antigravity-update-btn",
    "pref-antigravity-recheck-btn",
  ] as const;

  const setActionsBusy = (busy: boolean): void => {
    for (const id of actionButtonIds) {
      const btn = doc.getElementById(id) as HTMLButtonElement | null;
      if (btn) {
        btn.disabled = busy;
      }
    }
  };

  const runBusyAction = async (task: () => Promise<void>): Promise<void> => {
    setActionsBusy(true);
    try {
      await task();
    } finally {
      setActionsBusy(false);
    }
  };

  if (!(doc as unknown as Record<symbol, boolean>)[ANTIGRAVITY_PREFS_BOUND]) {
    (doc as unknown as Record<symbol, boolean>)[ANTIGRAVITY_PREFS_BOUND] = true;

    const persistBinaryPath = () => {
      if (!binaryInput) return;
      setPref("antigravityBinaryPath", binaryInput.value.trim());
      syncClearPathVisibility();
    };
    binaryInput?.addEventListener("input", syncClearPathVisibility);
    binaryInput?.addEventListener("change", () => {
      persistBinaryPath();
      void runBusyAction(async () => {
        const s = await service.refreshEnvironment();
        renderStatus(doc, s);
      });
    });
    binaryInput?.addEventListener("blur", persistBinaryPath);

    clearPathBtn?.addEventListener("click", () => {
      if (!binaryInput) return;
      binaryInput.value = "";
      persistBinaryPath();
      void runBusyAction(async () => {
        const s = await service.refreshEnvironment();
        renderStatus(doc, s);
      });
    });

    sandboxCheckbox?.addEventListener("command", () => {
      setPref("antigravitySandbox", sandboxCheckbox.checked);
    });
    mcpCheckbox?.addEventListener("command", () => {
      setPref("antigravityEnableZoteroMcp", mcpCheckbox.checked);
    });

    const modelList = doc.getElementById("pref-antigravity-model-select") as
      | (HTMLElement & { value?: string })
      | null;
    modelList?.addEventListener("command", () => {
      service.setSelectedModelId(String(modelList.value || ""));
    });

    doc
      .getElementById("pref-antigravity-recheck-btn")
      ?.addEventListener("click", () => {
        void runBusyAction(async () => {
          const snap = await service.refreshEnvironment();
          renderStatus(doc, snap);
        });
      });

    let copyResetTimer: ReturnType<typeof setTimeout> | null = null;
    copyCmdBtn?.addEventListener("click", () => {
      copyToClipboard(service.getInstallCommand());
      copyCmdBtn.dataset.copied = "true";
      copyCmdBtn.textContent = getString("pref-antigravity-copied-short");
      if (copyResetTimer) {
        clearTimeout(copyResetTimer);
      }
      copyResetTimer = setTimeout(() => {
        delete copyCmdBtn.dataset.copied;
        copyCmdBtn.textContent = getString("pref-antigravity-copy-short");
        copyResetTimer = null;
      }, 1800);
    });

    doc
      .getElementById("pref-antigravity-clear-log-btn")
      ?.addEventListener("click", clearLogs);

    doc
      .getElementById("pref-antigravity-install-btn")
      ?.addEventListener("click", () => {
        const command = service.getInstallCommand();
        const confirmMsg = getString("chat-antigravity-install-confirm", {
          args: { command },
        });
        if (
          typeof Services !== "undefined" &&
          Services.prompt?.confirm &&
          !Services.prompt.confirm(
            win as unknown as mozIDOMWindowProxy,
            getString("chat-antigravity-setup-title"),
            confirmMsg,
          )
        ) {
          return;
        }
        void runBusyAction(async () => {
          logLines.length = 0;
          const res = await service.installCli(appendLog);
          if (!res.success && res.errorMessage) {
            appendLog(`Error: ${res.errorMessage}`);
          }
          renderStatus(doc, res.snapshot);
        });
      });

    doc
      .getElementById("pref-antigravity-login-btn")
      ?.addEventListener("click", () => {
        void runBusyAction(async () => {
          logLines.length = 0;
          const res = await service.loginCli({ onLog: appendLog });
          if (!res.success && res.errorMessage) {
            appendLog(`Error: ${res.errorMessage}`);
          }
          renderStatus(doc, res.snapshot);
        });
      });

    doc
      .getElementById("pref-antigravity-update-btn")
      ?.addEventListener("click", () => {
        void runBusyAction(async () => {
          logLines.length = 0;
          const res = await service.updateCli(appendLog);
          if (!res.success && res.errorMessage) {
            appendLog(`Error: ${res.errorMessage}`);
          }
          renderStatus(doc, res.snapshot);
        });
      });

    const ensureCheckedWhenVisible = (): void => {
      const snap = service.getSnapshot();
      if (snap.checkedAt > 0 && snap.status !== "checking") {
        renderStatus(doc, snap);
        return;
      }
      void runBusyAction(async () => {
        const next = await service.ensureEnvironmentChecked();
        renderStatus(doc, next);
      });
    };

    const antigravityNavBtn = doc.querySelector(
      '#pref-section-nav [data-pref-section="antigravity"]',
    );
    antigravityNavBtn?.addEventListener("click", ensureCheckedWhenVisible);

    const unsub = service.subscribeSnapshot((snap) => renderStatus(doc, snap));
    win.addEventListener(
      "unload",
      () => {
        unsub();
        antigravityNavBtn?.removeEventListener(
          "click",
          ensureCheckedWhenVisible,
        );
        if (copyResetTimer) {
          clearTimeout(copyResetTimer);
          copyResetTimer = null;
        }
      },
      { once: true },
    );
  }

  const currentSnapshot = service.getSnapshot();
  renderStatus(doc, currentSnapshot);
  const antigravityPanel = doc.getElementById("pref-section-antigravity");
  const isPanelVisible = Boolean(antigravityPanel && !antigravityPanel.hidden);
  if (
    isPanelVisible &&
    (currentSnapshot.checkedAt === 0 || currentSnapshot.status === "checking")
  ) {
    await runBusyAction(async () => {
      const snapshot = await service.ensureEnvironmentChecked();
      renderStatus(doc, snapshot);
    });
  }
}
