import { getPref, setPref } from "../../utils/prefs";
import { getString } from "../../utils/locale";
import type { AntigravityEnvironmentSnapshot } from "../antigravity";
import { formatCodexReasoningEffortLabel, getCodexService } from "../codex";

const CODEX_PREFS_BOUND = Symbol("paperchat.codexPrefsBound");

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
  const hero = doc.getElementById("pref-codex-hero");
  const tabDot = doc.getElementById("pref-external-agent-dot-codex");
  const badge = doc.getElementById("pref-codex-status-badge");
  const detail = doc.getElementById("pref-codex-status-detail");
  const metaStrip = doc.getElementById("pref-codex-meta-strip");
  const pathHint = doc.getElementById("pref-codex-detected-path");
  const modelCount = doc.getElementById("pref-codex-model-count");
  const installBox = doc.getElementById("pref-codex-install-box");
  const installBtn = doc.getElementById(
    "pref-codex-install-btn",
  ) as HTMLButtonElement | null;
  const loginBtn = doc.getElementById(
    "pref-codex-login-btn",
  ) as HTMLButtonElement | null;
  const updateBtn = doc.getElementById(
    "pref-codex-update-btn",
  ) as HTMLButtonElement | null;
  const modelList = doc.getElementById("pref-codex-model-select") as
    | (HTMLElement & {
        value?: string;
        selectedIndex?: number;
        removeAllItems?: () => void;
      })
    | null;
  const modelPopup = doc.getElementById("pref-codex-model-popup");

  const versionLabel = snapshot.version || "CLI";

  if (hero) {
    hero.setAttribute("data-status", snapshot.status);
  }
  if (tabDot) {
    tabDot.setAttribute("data-status", snapshot.status);
  }

  if (badge) {
    badge.removeAttribute("data-l10n-id");
    badge.setAttribute("data-status", snapshot.status);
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
    detail.removeAttribute("data-l10n-id");
    switch (snapshot.status) {
      case "ready":
        detail.textContent =
          getString("pref-codex-status-detail-ready", {
            args: { version: versionLabel },
          }) + (snapshot.tierName ? ` (${snapshot.tierName})` : "");
        break;
      case "need_login":
        detail.textContent = getString("pref-codex-status-detail-need-login", {
          args: { version: versionLabel },
        });
        break;
      case "not_installed":
        detail.textContent = getString(
          "pref-codex-status-detail-not-installed",
        );
        break;
      case "error":
        detail.textContent =
          snapshot.errorMessage ||
          getString("pref-antigravity-status-badge-error");
        break;
      default:
        detail.textContent =
          getString("pref-codex-status-detail-checking") +
          (snapshot.version ? ` (codex ${snapshot.version})` : "");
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
    const selectedId = getCodexService().getSelectedModelId();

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

  const effortList = doc.getElementById("pref-codex-effort-select") as
    | (HTMLElement & { value?: string })
    | null;
  const effortPopup = doc.getElementById("pref-codex-effort-popup");
  if (effortList && effortPopup) {
    const service = getCodexService();
    effortPopup.textContent = "";

    const defaultItem = doc.createXULElement("menuitem");
    defaultItem.setAttribute(
      "label",
      getString("pref-codex-reasoning-effort-default"),
    );
    defaultItem.setAttribute("value", "");
    effortPopup.appendChild(defaultItem);

    for (const effort of service.getSupportedReasoningEfforts()) {
      const item = doc.createXULElement("menuitem");
      item.setAttribute("label", formatCodexReasoningEffortLabel(effort));
      item.setAttribute("value", effort);
      effortPopup.appendChild(item);
    }

    effortList.value = service.getEffectiveReasoningEffort() || "";
  }
}

export async function registerCodexPrefsScripts(win: Window): Promise<void> {
  const doc = win.document;
  const service = getCodexService();

  const binaryInput = doc.getElementById(
    "pref-codex-binary-path",
  ) as HTMLInputElement | null;
  const clearPathBtn = doc.getElementById(
    "pref-codex-clear-path-btn",
  ) as HTMLButtonElement | null;
  const advancedDetails = doc.getElementById(
    "pref-codex-advanced",
  ) as HTMLDetailsElement | null;
  const sandboxCheckbox = doc.getElementById(
    "pref-codex-sandbox",
  ) as XUL.Checkbox | null;
  const mcpCheckbox = doc.getElementById(
    "pref-codex-enable-mcp",
  ) as XUL.Checkbox | null;
  const cmdCode = doc.getElementById("pref-codex-install-cmd");
  const copyCmdBtn = doc.getElementById(
    "pref-codex-copy-cmd-btn",
  ) as HTMLButtonElement | null;
  const externalAgentsSection = doc.getElementById(
    "pref-section-external-agents",
  );
  const codexPanel = doc.getElementById("pref-external-agent-panel-codex");

  const isCodexVisible = (): boolean => {
    const outerVisible =
      !externalAgentsSection || !externalAgentsSection.hidden;
    const innerVisible = Boolean(codexPanel && !codexPanel.hidden);
    return outerVisible && innerVisible;
  };

  const ensureCheckedWhenVisible = (): void => {
    if (isCodexVisible()) {
      renderStatus(doc, service.getSnapshot());
      void service
        .ensureEnvironmentChecked()
        .then((snap) => {
          renderStatus(doc, snap);
        })
        .catch((error) => {
          ztoolkit.log("[Codex] Settings environment check failed:", error);
        });
    }
  };

  const syncClearPathVisibility = (): void => {
    if (!clearPathBtn || !binaryInput) return;
    clearPathBtn.hidden = binaryInput.value.trim().length === 0;
  };

  if (binaryInput) {
    const savedPath = String(getPref("codexBinaryPath") || "");
    binaryInput.value = savedPath;
    if (savedPath.trim().length > 0 && advancedDetails) {
      advancedDetails.open = true;
    }
    syncClearPathVisibility();
  }
  if (sandboxCheckbox) {
    sandboxCheckbox.checked = getPref("codexSandbox") !== false;
  }
  if (mcpCheckbox) {
    mcpCheckbox.checked = getPref("codexEnableZoteroMcp") !== false;
  }
  if (cmdCode) {
    cmdCode.textContent = service.getInstallCommand();
  }

  const logLines: string[] = [];
  const showLogDrawer = (): void => {
    const drawer = doc.getElementById("pref-codex-log-drawer");
    if (drawer) {
      drawer.hidden = false;
      drawer.removeAttribute("hidden");
    }
  };
  const hideLogDrawer = (): void => {
    const drawer = doc.getElementById("pref-codex-log-drawer");
    if (drawer) {
      drawer.hidden = true;
      drawer.setAttribute("hidden", "true");
    }
  };
  const appendLog = (line: string): void => {
    logLines.push(line);
    if (logLines.length > 200) {
      logLines.splice(0, logLines.length - 200);
    }
    showLogDrawer();
    const box = doc.getElementById("pref-codex-log-output");
    if (box) {
      box.textContent = logLines.join("\n");
      box.scrollTop = box.scrollHeight;
    }
  };

  const clearLogs = (): void => {
    logLines.length = 0;
    const box = doc.getElementById("pref-codex-log-output");
    if (box) {
      box.textContent = "";
    }
    hideLogDrawer();
  };

  const actionButtonIds = [
    "pref-codex-install-btn",
    "pref-codex-login-btn",
    "pref-codex-update-btn",
    "pref-codex-recheck-btn",
  ] as const;

  let actionBusy = false;
  const setActionsBusy = (busy: boolean): void => {
    actionBusy = busy;
    for (const id of actionButtonIds) {
      const btn = doc.getElementById(id) as HTMLButtonElement | null;
      if (btn) {
        btn.disabled = busy;
      }
    }
  };

  const runBusyAction = async (
    task: () => Promise<void>,
    options?: {
      buttonId?: (typeof actionButtonIds)[number];
      busyLabel?: string;
      idleLabel?: string;
    },
  ): Promise<void> => {
    if (actionBusy) return;
    const btn = options?.buttonId
      ? (doc.getElementById(options.buttonId) as HTMLButtonElement | null)
      : null;
    if (btn && options?.busyLabel) {
      btn.removeAttribute("data-l10n-id");
      btn.textContent = options.busyLabel;
    }
    setActionsBusy(true);
    try {
      await task();
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      ztoolkit.log("[Codex] Settings action failed:", error);
      appendLog(`⚠️ ${msg}`);
    } finally {
      if (btn && options?.idleLabel) {
        btn.textContent = options.idleLabel;
      }
      setActionsBusy(false);
    }
  };

  const bindTarget = (codexPanel ?? doc) as unknown as Record<symbol, boolean>;
  if (!bindTarget[CODEX_PREFS_BOUND]) {
    bindTarget[CODEX_PREFS_BOUND] = true;

    const persistBinaryPath = () => {
      if (!binaryInput) return;
      setPref("codexBinaryPath", binaryInput.value.trim());
      syncClearPathVisibility();
    };
    binaryInput?.addEventListener("input", syncClearPathVisibility);
    binaryInput?.addEventListener("change", () => {
      persistBinaryPath();
      void runBusyAction(async () => {
        await service.refreshEnvironment({ force: true });
      });
    });
    clearPathBtn?.addEventListener("click", () => {
      if (!binaryInput) return;
      binaryInput.value = "";
      persistBinaryPath();
      void runBusyAction(async () => {
        await service.refreshEnvironment({ force: true });
      });
    });

    sandboxCheckbox?.addEventListener("command", () => {
      setPref("codexSandbox", sandboxCheckbox.checked);
    });
    mcpCheckbox?.addEventListener("command", () => {
      setPref("codexEnableZoteroMcp", mcpCheckbox.checked);
    });

    const modelList = doc.getElementById("pref-codex-model-select") as
      | (HTMLElement & { value?: string })
      | null;
    modelList?.addEventListener("command", () => {
      service.setSelectedModelId(String(modelList.value || ""));
    });

    const effortList = doc.getElementById("pref-codex-effort-select") as
      | (HTMLElement & { value?: string })
      | null;
    effortList?.addEventListener("command", () => {
      service.setSelectedReasoningEffort(String(effortList.value || ""));
    });

    doc
      .getElementById("pref-codex-recheck-btn")
      ?.addEventListener("click", (event) => {
        event.preventDefault();
        void runBusyAction(
          async () => {
            await service.refreshEnvironment({ force: true });
          },
          {
            buttonId: "pref-codex-recheck-btn",
            busyLabel: getString("pref-antigravity-rechecking"),
            idleLabel: getString("pref-antigravity-recheck"),
          },
        );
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
      .getElementById("pref-codex-clear-log-btn")
      ?.addEventListener("click", clearLogs);

    doc
      .getElementById("pref-codex-install-btn")
      ?.addEventListener("click", () => {
        const command = service.getInstallCommand();
        const confirmMsg = getString("chat-codex-install-confirm", {
          args: { command },
        });
        if (
          typeof Services !== "undefined" &&
          Services.prompt?.confirm &&
          !Services.prompt.confirm(
            win as unknown as mozIDOMWindowProxy,
            getString("chat-codex-setup-title"),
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
      .getElementById("pref-codex-login-btn")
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
      .getElementById("pref-codex-update-btn")
      ?.addEventListener("click", (event) => {
        event.preventDefault();
        void runBusyAction(
          async () => {
            logLines.length = 0;
            appendLog(getString("pref-antigravity-updating"));
            const res = await service.updateCli(appendLog);
            const versionLabel = res.snapshot.version || "CLI";
            if (!res.success) {
              appendLog(
                `⚠️ ${getString("pref-antigravity-update-failed", {
                  args: { error: res.errorMessage || "Unknown error" },
                })}`,
              );
            } else if (res.alreadyLatest) {
              appendLog(
                `✓ ${getString("pref-antigravity-update-already-latest", {
                  args: { version: versionLabel },
                })}`,
              );
            } else {
              appendLog(
                `✓ ${getString("pref-antigravity-update-success", {
                  args: { version: versionLabel },
                })}`,
              );
            }
            renderStatus(doc, res.snapshot);
          },
          {
            buttonId: "pref-codex-update-btn",
            busyLabel: getString("pref-antigravity-updating"),
            idleLabel: getString("pref-antigravity-update"),
          },
        );
      });

    const unsub = service.subscribeSnapshot((snap) => renderStatus(doc, snap));
    const Observer = (
      win as unknown as { MutationObserver?: typeof MutationObserver }
    ).MutationObserver;
    const visibilityObserver =
      (externalAgentsSection || codexPanel) && Observer
        ? new Observer(ensureCheckedWhenVisible)
        : null;
    if (externalAgentsSection && visibilityObserver) {
      visibilityObserver.observe(externalAgentsSection, {
        attributes: true,
        attributeFilter: ["hidden"],
      });
    }
    if (codexPanel && visibilityObserver) {
      visibilityObserver.observe(codexPanel, {
        attributes: true,
        attributeFilter: ["hidden"],
      });
    }

    win.addEventListener(
      "unload",
      () => {
        unsub();
        visibilityObserver?.disconnect();
        if (copyResetTimer) {
          clearTimeout(copyResetTimer);
          copyResetTimer = null;
        }
      },
      { once: true },
    );
  }

  renderStatus(doc, service.getSnapshot());
  ensureCheckedWhenVisible();
}
