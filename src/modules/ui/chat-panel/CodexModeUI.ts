import { config } from "../../../../package.json";
import { getString } from "../../../utils/locale";
import type { AntigravityEnvironmentSnapshot } from "../../antigravity";
import { formatCodexReasoningEffortLabel, getCodexService } from "../../codex";
import { openCodexSettings } from "../../preferences/navigation";
import { hideAntigravitySetupCard } from "./AntigravityModeUI";
import { createElement } from "./ChatPanelBuilder";
import { getCurrentTheme } from "./ChatPanelTheme";
import { createCodexReasoningSlider } from "./CodexReasoningSlider";
import type { ThemeColors } from "./types";

function copyTextToClipboard(text: string): boolean {
  try {
    if (typeof Components !== "undefined" && typeof Ci !== "undefined") {
      const classes = Components.classes as unknown as Record<
        string,
        { getService(iface: unknown): { copyString(str: string): void } }
      >;
      const helper = classes[
        "@mozilla.org/widget/clipboardhelper;1"
      ]?.getService(Ci.nsIClipboardHelper);
      if (helper) {
        helper.copyString(text);
        return true;
      }
    }
  } catch {
    // Fall through to navigator.clipboard.
  }
  try {
    void navigator.clipboard?.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function createCodexComposerSection(
  doc: Document,
  _theme: ThemeColors,
): { toggleBtn: HTMLElement; setupCard: HTMLElement } {
  const iconUrl = `chrome://${config.addonRef}/content/icons/codex.svg`;
  const setupCard = createElement(
    doc,
    "div",
    { display: "none" },
    { id: "chat-codex-setup-card", class: "chat-antigravity-setup-card" },
  );

  const header = createElement(
    doc,
    "div",
    {},
    { class: "chat-antigravity-setup-header" },
  );
  const titleWrap = createElement(
    doc,
    "div",
    {},
    { class: "chat-antigravity-setup-title-wrap" },
  );
  const titleIcon = createElement(
    doc,
    "img",
    {},
    {
      class: "chat-antigravity-icon",
      alt: "",
    },
  ) as HTMLImageElement;
  titleIcon.src = iconUrl;
  const titleText = createElement(
    doc,
    "span",
    {},
    {
      id: "chat-codex-setup-title",
      class: "chat-antigravity-setup-title",
    },
  );
  titleText.textContent = getString("chat-codex-setup-title");
  titleWrap.appendChild(titleIcon);
  titleWrap.appendChild(titleText);

  const closeBtn = createElement(
    doc,
    "button",
    {},
    {
      id: "chat-codex-setup-close",
      class: "chat-antigravity-setup-close",
      type: "button",
      "aria-label": getString("chat-antigravity-cancel-btn"),
    },
  );
  closeBtn.textContent = "×";
  header.appendChild(titleWrap);
  header.appendChild(closeBtn);
  setupCard.appendChild(header);

  const desc = createElement(
    doc,
    "div",
    {},
    {
      id: "chat-codex-setup-desc",
      class: "chat-antigravity-setup-desc",
    },
  );
  setupCard.appendChild(desc);

  const cmdPreview = createElement(
    doc,
    "code",
    {},
    {
      id: "chat-codex-setup-cmd",
      class: "chat-antigravity-setup-cmd",
    },
  );
  cmdPreview.textContent = getCodexService().getInstallCommand();
  setupCard.appendChild(cmdPreview);

  const actions = createElement(
    doc,
    "div",
    {},
    { class: "chat-antigravity-setup-actions" },
  );
  const primaryBtn = createElement(
    doc,
    "button",
    {},
    {
      id: "chat-codex-setup-primary",
      class: "chat-antigravity-btn chat-antigravity-btn--primary",
      type: "button",
    },
  );
  const copyBtn = createElement(
    doc,
    "button",
    {},
    {
      id: "chat-codex-setup-copy",
      class: "chat-antigravity-btn",
      type: "button",
    },
  );
  copyBtn.textContent = getString("chat-antigravity-copy-cmd-btn");
  const recheckBtn = createElement(
    doc,
    "button",
    {},
    {
      id: "chat-codex-setup-recheck",
      class: "chat-antigravity-btn",
      type: "button",
    },
  );
  recheckBtn.textContent = getString("chat-antigravity-recheck-btn");
  const settingsLinkBtn = createElement(
    doc,
    "button",
    {},
    {
      id: "chat-codex-setup-settings",
      class: "chat-antigravity-btn chat-antigravity-btn--ghost",
      type: "button",
    },
  );
  settingsLinkBtn.textContent = getString("chat-antigravity-open-settings-btn");

  actions.appendChild(primaryBtn);
  actions.appendChild(copyBtn);
  actions.appendChild(recheckBtn);
  actions.appendChild(settingsLinkBtn);
  setupCard.appendChild(actions);

  const logBox = createElement(
    doc,
    "pre",
    { display: "none" },
    {
      id: "chat-codex-setup-log",
      class: "chat-antigravity-setup-log",
    },
  );
  setupCard.appendChild(logBox);

  // Frameless icon-only toggle matching Antigravity logo in composer top bar
  const toggleBtn = createElement(
    doc,
    "button",
    {
      appearance: "none",
      position: "relative",
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      width: "20px",
      height: "20px",
      minWidth: "20px",
      minHeight: "20px",
      maxWidth: "20px",
      maxHeight: "20px",
      padding: "0",
      margin: "0",
      boxSizing: "border-box",
      borderRadius: "4px",
      border: "none",
      background: "transparent",
      boxShadow: "none",
      cursor: "pointer",
      flexShrink: "0",
      overflow: "visible",
      transition: "transform 120ms ease",
    },
    {
      id: "chat-codex-toggle-btn",
      class: "chat-antigravity-toggle-btn chat-codex-toggle-btn",
      type: "button",
      title: getString("chat-codex-toggle-title"),
      "aria-label": getString("chat-codex-toggle-title"),
      "aria-pressed": "false",
    },
  );
  const icon = createElement(
    doc,
    "img",
    {
      width: "16px",
      height: "16px",
      display: "block",
      flexShrink: "0",
      objectFit: "contain",
      pointerEvents: "none",
      opacity: "0.38",
      filter: "grayscale(1)",
      transform: "scale(1)",
      transition: "opacity 160ms ease, filter 180ms ease, transform 140ms ease",
    },
    { class: "chat-antigravity-icon chat-codex-icon", alt: "" },
  ) as HTMLImageElement;
  icon.src = iconUrl;
  const statusDot = createElement(
    doc,
    "span",
    {
      position: "absolute",
      top: "-2px",
      right: "-2px",
      width: "5px",
      height: "5px",
      borderRadius: "50%",
      display: "none",
      pointerEvents: "none",
    },
    {
      id: "chat-codex-status-dot",
      class: "chat-antigravity-status-dot",
      "aria-hidden": "true",
    },
  );
  toggleBtn.appendChild(icon);
  toggleBtn.appendChild(statusDot);

  return { toggleBtn, setupCard };
}

export function showCodexSetupCard(container: HTMLElement): void {
  hideAntigravitySetupCard(container);
  const card = container.querySelector(
    "#chat-codex-setup-card",
  ) as HTMLElement | null;
  if (card) {
    card.style.display = "flex";
  }
}

export function hideCodexSetupCard(container: HTMLElement): void {
  const card = container.querySelector(
    "#chat-codex-setup-card",
  ) as HTMLElement | null;
  if (card) {
    card.style.display = "none";
  }
}

export function bindCodexComposerUI(
  container: HTMLElement,
  onModeOrModelsChanged: () => void,
): () => void {
  const service = getCodexService();
  const toggleBtn = container.querySelector(
    "#chat-codex-toggle-btn",
  ) as HTMLButtonElement | null;
  const toggleIcon = toggleBtn?.querySelector(
    ".chat-codex-icon",
  ) as HTMLImageElement | null;
  const statusDot = container.querySelector(
    "#chat-codex-status-dot",
  ) as HTMLElement | null;
  const setupCard = container.querySelector(
    "#chat-codex-setup-card",
  ) as HTMLElement | null;
  const descEl = container.querySelector(
    "#chat-codex-setup-desc",
  ) as HTMLElement | null;
  const cmdEl = container.querySelector(
    "#chat-codex-setup-cmd",
  ) as HTMLElement | null;
  const primaryBtn = container.querySelector(
    "#chat-codex-setup-primary",
  ) as HTMLButtonElement | null;
  const copyBtn = container.querySelector(
    "#chat-codex-setup-copy",
  ) as HTMLButtonElement | null;
  const recheckBtn = container.querySelector(
    "#chat-codex-setup-recheck",
  ) as HTMLButtonElement | null;
  const settingsBtn = container.querySelector(
    "#chat-codex-setup-settings",
  ) as HTMLButtonElement | null;
  const closeBtn = container.querySelector(
    "#chat-codex-setup-close",
  ) as HTMLButtonElement | null;
  const logBox = container.querySelector(
    "#chat-codex-setup-log",
  ) as HTMLElement | null;

  let busy = false;
  let hoveringToggle = false;
  const logLines: string[] = [];

  const appendLog = (line: string): void => {
    logLines.push(line);
    if (logLines.length > 120) {
      logLines.splice(0, logLines.length - 120);
    }
    if (logBox) {
      logBox.style.display = "block";
      logBox.textContent = logLines.join("\n");
      logBox.scrollTop = logBox.scrollHeight;
    }
  };

  const applyToggleAppearance = (
    enabled: boolean,
    snapshot: AntigravityEnvironmentSnapshot,
  ): void => {
    if (!toggleBtn) return;
    const isDark =
      container.getAttribute("data-theme") === "dark" ||
      getCurrentTheme().containerBg === "#1e1e1e";

    toggleBtn.classList.toggle("is-active", enabled);
    toggleBtn.setAttribute("aria-pressed", enabled ? "true" : "false");

    toggleBtn.style.background = "transparent";
    toggleBtn.style.border = "none";
    toggleBtn.style.boxShadow = "none";

    if (enabled) {
      if (toggleIcon) {
        toggleIcon.style.opacity = "1";
        toggleIcon.style.filter = isDark
          ? "saturate(1.15) brightness(1.06) drop-shadow(0 0 4px rgba(122, 157, 255, 0.5))"
          : "saturate(1.12) drop-shadow(0 0 3px rgba(57, 65, 255, 0.32))";
        toggleIcon.style.transform = hoveringToggle
          ? "scale(1.08)"
          : "scale(1)";
      }
    } else if (toggleIcon) {
      toggleIcon.style.opacity = hoveringToggle
        ? "0.78"
        : isDark
          ? "0.5"
          : "0.48";
      toggleIcon.style.filter = hoveringToggle
        ? "grayscale(0.35)"
        : isDark
          ? "grayscale(1) brightness(1.15)"
          : "grayscale(1)";
      toggleIcon.style.transform = hoveringToggle ? "scale(1.08)" : "scale(1)";
    }

    if (statusDot) {
      statusDot.dataset.status = snapshot.status;
      if (snapshot.status === "need_login") {
        statusDot.style.display = "block";
        statusDot.style.background = isDark ? "#e5b567" : "#d97706";
        statusDot.style.boxShadow = isDark
          ? "0 0 0 1.5px #252621"
          : "0 0 0 1.5px #fdfcf8";
      } else if (snapshot.status === "error") {
        statusDot.style.display = "block";
        statusDot.style.background = isDark ? "#ef9a94" : "#dc2626";
        statusDot.style.boxShadow = isDark
          ? "0 0 0 1.5px #252621"
          : "0 0 0 1.5px #fdfcf8";
      } else {
        statusDot.style.display = "none";
      }
    }
  };

  const renderState = (snapshot: AntigravityEnvironmentSnapshot): void => {
    const enabled = service.isCodexModeEnabled();
    applyToggleAppearance(enabled, snapshot);

    if (!descEl || !primaryBtn || !cmdEl) return;

    if (snapshot.status === "not_installed") {
      descEl.textContent = getString("chat-codex-setup-desc-not-installed");
      cmdEl.style.display = "block";
      primaryBtn.style.display = "inline-flex";
      primaryBtn.disabled = busy;
      primaryBtn.textContent = busy
        ? getString("chat-antigravity-installing-btn")
        : getString("chat-codex-install-btn");
      if (copyBtn) copyBtn.style.display = "inline-flex";
    } else if (snapshot.status === "need_login") {
      descEl.textContent = getString("chat-codex-setup-desc-need-login", {
        args: { version: snapshot.version || "CLI" },
      });
      cmdEl.style.display = "none";
      primaryBtn.style.display = "inline-flex";
      primaryBtn.disabled = busy;
      primaryBtn.textContent = busy
        ? getString("chat-antigravity-logging-in-btn")
        : getString("chat-codex-login-btn");
      if (copyBtn) copyBtn.style.display = "none";
    } else if (snapshot.status === "error") {
      descEl.textContent = getString("chat-codex-setup-desc-error", {
        args: { error: snapshot.errorMessage || "Unknown error" },
      });
      const hasInstalledBinary = Boolean(snapshot.binaryPath);
      cmdEl.style.display = hasInstalledBinary ? "none" : "block";
      primaryBtn.style.display = "inline-flex";
      primaryBtn.disabled = busy;
      primaryBtn.textContent = hasInstalledBinary
        ? getString("chat-antigravity-recheck-btn")
        : getString("chat-codex-install-btn");
      if (copyBtn) {
        copyBtn.style.display = hasInstalledBinary ? "none" : "inline-flex";
      }
      if (recheckBtn) {
        recheckBtn.style.display = hasInstalledBinary ? "none" : "inline-flex";
      }
    } else if (snapshot.status === "checking") {
      descEl.textContent = getString("pref-codex-status-detail-checking");
      cmdEl.style.display = "none";
      primaryBtn.style.display = "none";
      if (copyBtn) copyBtn.style.display = "none";
      if (recheckBtn) recheckBtn.style.display = "inline-flex";
    } else {
      if (setupCard) setupCard.style.display = "none";
    }
    if (recheckBtn) {
      recheckBtn.disabled = busy || snapshot.status === "checking";
      if (snapshot.status !== "error") {
        recheckBtn.style.display = "inline-flex";
      }
    }
  };

  const onToggleClick = async (): Promise<void> => {
    if (service.isCodexModeEnabled()) {
      service.setEngineMode("api");
      hideCodexSetupCard(container);
      onModeOrModelsChanged();
      return;
    }

    hideAntigravitySetupCard(container);
    const existing = service.getSnapshot();
    if (existing.status === "ready") {
      service.setEngineMode("codex");
      hideCodexSetupCard(container);
      onModeOrModelsChanged();
      void service.ensureEnvironmentChecked().catch(() => undefined);
      return;
    }

    renderState({ ...existing, status: "checking" });
    showCodexSetupCard(container);

    const snapshot =
      existing.status === "checking"
        ? await service.ensureEnvironmentChecked()
        : await service.refreshEnvironment({ force: true });
    if (snapshot.status === "ready") {
      service.setEngineMode("codex");
      hideCodexSetupCard(container);
      onModeOrModelsChanged();
      return;
    }

    renderState(snapshot);
    showCodexSetupCard(container);
  };

  const onPrimaryClick = async (): Promise<void> => {
    if (busy) return;
    const current = service.getSnapshot();

    if (current.status === "error" && current.binaryPath) {
      await onRecheckClick();
      return;
    }

    if (current.status === "need_login") {
      busy = true;
      logLines.length = 0;
      renderState(current);
      try {
        const res = await service.loginCli({ onLog: appendLog });
        if (res.success && res.snapshot.status === "ready") {
          service.setEngineMode("codex");
          hideCodexSetupCard(container);
          onModeOrModelsChanged();
        } else if (res.errorMessage) {
          appendLog(`Error: ${res.errorMessage}`);
        }
      } finally {
        busy = false;
        renderState(service.getSnapshot());
      }
      return;
    }

    const command = service.getInstallCommand();
    const confirmMsg = getString("chat-codex-install-confirm", {
      args: { command },
    });
    if (
      typeof Services !== "undefined" &&
      Services.prompt?.confirm &&
      !Services.prompt.confirm(
        Zotero.getMainWindow() as unknown as mozIDOMWindowProxy,
        getString("chat-codex-setup-title"),
        confirmMsg,
      )
    ) {
      return;
    }

    busy = true;
    logLines.length = 0;
    renderState(current);
    try {
      const res = await service.installCli(appendLog);
      if (res.success && res.snapshot.status === "ready") {
        service.setEngineMode("codex");
        hideCodexSetupCard(container);
        onModeOrModelsChanged();
      } else if (res.errorMessage) {
        appendLog(`Error: ${res.errorMessage}`);
      }
    } finally {
      busy = false;
      renderState(service.getSnapshot());
    }
  };

  const onCopyClick = (): void => {
    copyTextToClipboard(service.getInstallCommand());
    if (copyBtn) {
      const orig = copyBtn.textContent;
      copyBtn.textContent = getString("chat-antigravity-copied-cmd");
      setTimeout(() => {
        copyBtn.textContent = orig;
      }, 1800);
    }
  };

  const onRecheckClick = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    renderState({ ...service.getSnapshot(), status: "checking" });
    try {
      const next = await service.refreshEnvironment({ force: true });
      if (next.status === "ready") {
        service.setEngineMode("codex");
        hideCodexSetupCard(container);
        onModeOrModelsChanged();
      }
    } finally {
      busy = false;
      renderState(service.getSnapshot());
    }
  };

  const onSettingsClick = (): void => {
    openCodexSettings();
  };

  const onCloseClick = (): void => {
    service.cancelActiveSetupOperation();
    hideCodexSetupCard(container);
  };

  const onToggleMouseEnter = (): void => {
    hoveringToggle = true;
    applyToggleAppearance(service.isCodexModeEnabled(), service.getSnapshot());
  };

  const onToggleMouseLeave = (): void => {
    hoveringToggle = false;
    applyToggleAppearance(service.isCodexModeEnabled(), service.getSnapshot());
  };

  toggleBtn?.addEventListener("click", onToggleClick);
  toggleBtn?.addEventListener("mouseenter", onToggleMouseEnter);
  toggleBtn?.addEventListener("mouseleave", onToggleMouseLeave);
  primaryBtn?.addEventListener("click", onPrimaryClick);
  copyBtn?.addEventListener("click", onCopyClick);
  recheckBtn?.addEventListener("click", onRecheckClick);
  settingsBtn?.addEventListener("click", onSettingsClick);
  closeBtn?.addEventListener("click", onCloseClick);

  const unsubSnapshot = service.subscribeSnapshot((snap) => {
    renderState(snap);
    if (service.isCodexModeEnabled()) {
      if (snap.status !== "ready" && snap.status !== "checking") {
        showCodexSetupCard(container);
      }
      onModeOrModelsChanged();
    }
  });
  const unsubMode = service.subscribeMode(() => {
    renderState(service.getSnapshot());
    onModeOrModelsChanged();
  });

  renderState(service.getSnapshot());
  if (service.isCodexModeEnabled()) {
    void service.ensureEnvironmentChecked();
  }

  return () => {
    toggleBtn?.removeEventListener("click", onToggleClick);
    toggleBtn?.removeEventListener("mouseenter", onToggleMouseEnter);
    toggleBtn?.removeEventListener("mouseleave", onToggleMouseLeave);
    primaryBtn?.removeEventListener("click", onPrimaryClick);
    copyBtn?.removeEventListener("click", onCopyClick);
    recheckBtn?.removeEventListener("click", onRecheckClick);
    settingsBtn?.removeEventListener("click", onSettingsClick);
    closeBtn?.removeEventListener("click", onCloseClick);
    unsubSnapshot();
    unsubMode();
  };
}

export function getCodexModelSelectorSummary(): string {
  const service = getCodexService();
  const snap = service.getSnapshot();
  const selectedId = service.getSelectedModelId();
  const matched = snap.models.find((m) => m.modelId === selectedId);
  const effort = service.getEffectiveReasoningEffort(selectedId);
  const effortSuffix = effort
    ? ` (${formatCodexReasoningEffortLabel(effort)})`
    : "";
  if (matched) {
    return `Codex · ${matched.name}${effortSuffix}`;
  }
  if (selectedId) {
    return `Codex · ${selectedId}${effortSuffix}`;
  }
  return getString("chat-codex-mode");
}

export function populateCodexModelDropdown(
  container: HTMLElement,
  dropdown: HTMLElement,
  onSelected: () => void,
): void {
  const doc = container.ownerDocument!;
  const theme = getCurrentTheme();
  const service = getCodexService();
  let view: "slider" | "models" = "slider";

  const renderView = (): void => {
    const snap = service.getSnapshot();
    const selectedId = service.getSelectedModelId();
    const matched = snap.models.find((m) => m.modelId === selectedId);
    const activeModelLabel =
      matched?.name ||
      selectedId ||
      (snap.status === "checking"
        ? getString("pref-codex-status-detail-checking")
        : getString("chat-codex-not-ready"));

    dropdown.textContent = "";

    if (view === "slider" && snap.models.length > 0) {
      dropdown.style.overflowX = "visible";
      dropdown.style.overflowY = "visible";

      const supportedEfforts = service.getSupportedReasoningEfforts(selectedId);
      const ultraCard = createCodexReasoningSlider(doc, theme, {
        supported: supportedEfforts,
        selected: service.getEffectiveReasoningEffort(selectedId),
        modelName: activeModelLabel,
        tierName: snap.tierName,
        onChange: (effort) => {
          service.setSelectedReasoningEffort(effort);
        },
        onModelTriggerClick: () => {
          view = "models";
          renderView();
        },
        onRefreshClick: () => {
          void service.refreshEnvironment({ force: true }).then(() => {
            renderView();
          });
        },
        onSettingsClick: () => {
          onSelected();
          openCodexSettings();
        },
      });
      ultraCard.style.borderRadius = "12px";
      dropdown.appendChild(ultraCard);
      return;
    }

    dropdown.style.overflowX = "hidden";
    dropdown.style.overflowY = "hidden";

    const wrapper = createElement(doc, "div", {
      display: "flex",
      flexDirection: "column",
      width: "100%",
      maxHeight: "inherit",
      minHeight: "0",
    });

    const header = createElement(doc, "div", {
      padding: "7px 10px",
      fontSize: "11px",
      fontWeight: "600",
      color: theme.textSecondary,
      borderBottom: `1px solid ${theme.borderColor}`,
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: "6px",
    });

    const headerLeft = createElement(doc, "div", {
      display: "flex",
      alignItems: "center",
      gap: "6px",
      minWidth: "0",
    });

    if (snap.models.length > 0) {
      const backBtn = createElement(
        doc,
        "button",
        {
          border: "none",
          background: "transparent",
          color: theme.textSecondary,
          fontSize: "13px",
          lineHeight: "1",
          cursor: "pointer",
          padding: "2px 4px",
          borderRadius: "4px",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
        },
        { type: "button", "aria-label": "Back" },
      );
      backBtn.textContent = "‹";
      backBtn.addEventListener("mouseenter", () => {
        backBtn.style.background = theme.dropdownItemHoverBg;
        backBtn.style.color = theme.textPrimary;
      });
      backBtn.addEventListener("mouseleave", () => {
        backBtn.style.background = "transparent";
        backBtn.style.color = theme.textSecondary;
      });
      backBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        view = "slider";
        renderView();
      });
      headerLeft.appendChild(backBtn);
    }

    const headerTitle = createElement(doc, "span", {
      overflow: "hidden",
      textOverflow: "ellipsis",
      whiteSpace: "nowrap",
    });
    const versionSuffix = snap.version ? ` (${snap.version})` : "";
    headerTitle.textContent = `Codex${versionSuffix}`;
    headerLeft.appendChild(headerTitle);
    header.appendChild(headerLeft);

    if (snap.tierName) {
      const tierBadge = createElement(doc, "span", {
        fontSize: "10px",
        fontWeight: "500",
        padding: "1px 6px",
        borderRadius: "999px",
        background: theme.buttonBg,
        color: theme.textSecondary,
        flexShrink: "0",
      });
      tierBadge.textContent = snap.tierName;
      header.appendChild(tierBadge);
    }
    wrapper.appendChild(header);

    const list = createElement(doc, "div", {
      minHeight: "0",
      overflowY: "auto",
      overflowX: "hidden",
      flex: "1 1 auto",
    });

    if (snap.models.length === 0) {
      const empty = createElement(doc, "div", {
        padding: "12px",
        fontSize: "12px",
        color: theme.textSecondary,
      });
      empty.textContent =
        snap.status === "checking"
          ? getString("pref-codex-status-detail-checking")
          : getString("chat-codex-not-ready");
      list.appendChild(empty);
    } else {
      for (const model of snap.models) {
        const isCurrent = model.modelId === selectedId;
        const item = createElement(doc, "div", {
          padding: "8px 12px",
          fontSize: "12px",
          cursor: "pointer",
          display: "flex",
          alignItems: "center",
          gap: "8px",
          background: isCurrent ? theme.dropdownItemHoverBg : "transparent",
          color: isCurrent ? theme.inputFocusBorderColor : theme.textPrimary,
        });
        if (isCurrent) {
          const check = createElement(doc, "span", {
            color: theme.inputFocusBorderColor,
            fontWeight: "700",
            flexShrink: "0",
          });
          check.textContent = "✓";
          item.appendChild(check);
        }
        const text = createElement(doc, "span", {
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
        });
        text.textContent = model.name;
        item.appendChild(text);

        item.addEventListener("mouseenter", () => {
          if (!isCurrent) item.style.background = theme.dropdownItemHoverBg;
        });
        item.addEventListener("mouseleave", () => {
          if (!isCurrent) item.style.background = "transparent";
        });
        item.addEventListener("click", (event) => {
          event.stopPropagation();
          service.setSelectedModelId(model.modelId);
          view = "slider";
          renderView();
        });
        list.appendChild(item);
      }
    }

    wrapper.appendChild(list);

    const footer = createElement(doc, "div", {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      gap: "8px",
      padding: "6px 10px",
      borderTop: `1px solid ${theme.borderColor}`,
      background: theme.buttonBg,
      flexShrink: "0",
    });

    const refreshBtn = createElement(
      doc,
      "button",
      {
        border: "none",
        background: "transparent",
        color: theme.textSecondary,
        fontSize: "11px",
        cursor: "pointer",
        padding: "2px 4px",
      },
      { type: "button" },
    );
    refreshBtn.textContent = getString("chat-codex-refresh-models");
    refreshBtn.addEventListener("click", async (event) => {
      event.stopPropagation();
      await service.refreshEnvironment({ force: true });
      renderView();
    });

    const settingsBtn = createElement(
      doc,
      "button",
      {
        border: "none",
        background: "transparent",
        color: theme.inputFocusBorderColor,
        fontSize: "11px",
        cursor: "pointer",
        padding: "2px 4px",
      },
      { type: "button" },
    );
    settingsBtn.textContent = getString("chat-antigravity-open-settings-btn");
    settingsBtn.addEventListener("click", () => {
      onSelected();
      openCodexSettings();
    });

    footer.appendChild(refreshBtn);
    footer.appendChild(settingsBtn);
    wrapper.appendChild(footer);
    dropdown.appendChild(wrapper);
  };

  renderView();
}
