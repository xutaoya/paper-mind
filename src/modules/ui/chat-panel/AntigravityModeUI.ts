import { config } from "../../../../package.json";
import { getString } from "../../../utils/locale";
import {
  getAntigravityService,
  type AntigravityEnvironmentSnapshot,
} from "../../antigravity";
import { openAntigravitySettings } from "../../preferences/navigation";
import { createElement } from "./ChatPanelBuilder";
import { getCurrentTheme } from "./ChatPanelTheme";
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

export function createAntigravityComposerSection(
  doc: Document,
  _theme: ThemeColors,
): { toggleBtn: HTMLElement; setupCard: HTMLElement } {
  const iconUrl = `chrome://${config.addonRef}/content/icons/antigravity.svg`;
  const setupCard = createElement(
    doc,
    "div",
    { display: "none" },
    { id: "chat-antigravity-setup-card", class: "chat-antigravity-setup-card" },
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
      id: "chat-antigravity-setup-title",
      class: "chat-antigravity-setup-title",
    },
  );
  titleText.textContent = getString("chat-antigravity-setup-title");
  titleWrap.appendChild(titleIcon);
  titleWrap.appendChild(titleText);

  const closeBtn = createElement(
    doc,
    "button",
    {},
    {
      id: "chat-antigravity-setup-close",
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
      id: "chat-antigravity-setup-desc",
      class: "chat-antigravity-setup-desc",
    },
  );
  setupCard.appendChild(desc);

  const cmdPreview = createElement(
    doc,
    "code",
    {},
    {
      id: "chat-antigravity-setup-cmd",
      class: "chat-antigravity-setup-cmd",
    },
  );
  cmdPreview.textContent = getAntigravityService().getInstallCommand();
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
      id: "chat-antigravity-setup-primary",
      class: "chat-antigravity-btn chat-antigravity-btn--primary",
      type: "button",
    },
  );
  const copyBtn = createElement(
    doc,
    "button",
    {},
    {
      id: "chat-antigravity-setup-copy",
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
      id: "chat-antigravity-setup-recheck",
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
      id: "chat-antigravity-setup-settings",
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
      id: "chat-antigravity-setup-log",
      class: "chat-antigravity-setup-log",
    },
  );
  setupCard.appendChild(logBox);

  // Frameless icon-only toggle placed in the composer top row next to PDF badge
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
      id: "chat-antigravity-toggle-btn",
      class: "chat-antigravity-toggle-btn",
      type: "button",
      title: getString("chat-antigravity-toggle-title"),
      "aria-label": getString("chat-antigravity-toggle-title"),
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
    { class: "chat-antigravity-icon", alt: "" },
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
      id: "chat-antigravity-status-dot",
      class: "chat-antigravity-status-dot",
      "aria-hidden": "true",
    },
  );
  toggleBtn.appendChild(icon);
  toggleBtn.appendChild(statusDot);

  return { toggleBtn, setupCard };
}

export function showAntigravitySetupCard(container: HTMLElement): void {
  const codexCard = container.querySelector(
    "#chat-codex-setup-card",
  ) as HTMLElement | null;
  if (codexCard) {
    codexCard.style.display = "none";
  }
  const card = container.querySelector(
    "#chat-antigravity-setup-card",
  ) as HTMLElement | null;
  if (card) {
    card.style.display = "flex";
  }
}

export function hideAntigravitySetupCard(container: HTMLElement): void {
  const card = container.querySelector(
    "#chat-antigravity-setup-card",
  ) as HTMLElement | null;
  if (card) {
    card.style.display = "none";
  }
}

export function bindAntigravityComposerUI(
  container: HTMLElement,
  onModeOrModelsChanged: () => void,
): () => void {
  const service = getAntigravityService();
  const toggleBtn = container.querySelector(
    "#chat-antigravity-toggle-btn",
  ) as HTMLButtonElement | null;
  const toggleIcon = toggleBtn?.querySelector(
    ".chat-antigravity-icon",
  ) as HTMLImageElement | null;
  const statusDot = container.querySelector(
    "#chat-antigravity-status-dot",
  ) as HTMLElement | null;
  const setupCard = container.querySelector(
    "#chat-antigravity-setup-card",
  ) as HTMLElement | null;
  const descEl = container.querySelector(
    "#chat-antigravity-setup-desc",
  ) as HTMLElement | null;
  const cmdEl = container.querySelector(
    "#chat-antigravity-setup-cmd",
  ) as HTMLElement | null;
  const primaryBtn = container.querySelector(
    "#chat-antigravity-setup-primary",
  ) as HTMLButtonElement | null;
  const copyBtn = container.querySelector(
    "#chat-antigravity-setup-copy",
  ) as HTMLButtonElement | null;
  const recheckBtn = container.querySelector(
    "#chat-antigravity-setup-recheck",
  ) as HTMLButtonElement | null;
  const settingsBtn = container.querySelector(
    "#chat-antigravity-setup-settings",
  ) as HTMLButtonElement | null;
  const closeBtn = container.querySelector(
    "#chat-antigravity-setup-close",
  ) as HTMLButtonElement | null;
  const logBox = container.querySelector(
    "#chat-antigravity-setup-log",
  ) as HTMLElement | null;

  let busy = false;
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

  let hoveringToggle = false;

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
          ? "saturate(1.15) brightness(1.06) drop-shadow(0 0 4px rgba(96, 165, 250, 0.45))"
          : "saturate(1.12) drop-shadow(0 0 3px rgba(59, 130, 246, 0.34))";
        toggleIcon.style.transform = hoveringToggle
          ? "scale(1.08)"
          : "scale(1)";
      }
    } else {
      if (toggleIcon) {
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
        toggleIcon.style.transform = hoveringToggle
          ? "scale(1.08)"
          : "scale(1)";
      }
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
    const enabled = service.isAntigravityModeEnabled();
    applyToggleAppearance(enabled, snapshot);

    if (!descEl || !primaryBtn || !cmdEl) return;

    if (snapshot.status === "not_installed") {
      descEl.textContent = getString(
        "chat-antigravity-setup-desc-not-installed",
      );
      cmdEl.style.display = "block";
      primaryBtn.style.display = "inline-flex";
      primaryBtn.disabled = busy;
      primaryBtn.textContent = busy
        ? getString("chat-antigravity-installing-btn")
        : getString("chat-antigravity-install-btn");
      if (copyBtn) copyBtn.style.display = "inline-flex";
    } else if (snapshot.status === "need_login") {
      descEl.textContent = getString("chat-antigravity-setup-desc-need-login", {
        args: { version: snapshot.version || "CLI" },
      });
      cmdEl.style.display = "none";
      primaryBtn.style.display = "inline-flex";
      primaryBtn.disabled = busy;
      primaryBtn.textContent = busy
        ? getString("chat-antigravity-logging-in-btn")
        : getString("chat-antigravity-login-btn");
      if (copyBtn) copyBtn.style.display = "none";
    } else if (snapshot.status === "error") {
      descEl.textContent = getString("chat-antigravity-setup-desc-error", {
        args: { error: snapshot.errorMessage || "Unknown error" },
      });
      const hasInstalledBinary = Boolean(snapshot.binaryPath);
      cmdEl.style.display = hasInstalledBinary ? "none" : "block";
      primaryBtn.style.display = "inline-flex";
      primaryBtn.disabled = busy;
      primaryBtn.textContent = hasInstalledBinary
        ? getString("chat-antigravity-recheck-btn")
        : getString("chat-antigravity-install-btn");
      if (copyBtn) {
        copyBtn.style.display = hasInstalledBinary ? "none" : "inline-flex";
      }
      if (recheckBtn) {
        recheckBtn.style.display = hasInstalledBinary ? "none" : "inline-flex";
      }
    } else if (snapshot.status === "checking") {
      descEl.textContent = getString("pref-antigravity-status-checking");
      cmdEl.style.display = "none";
      primaryBtn.style.display = "none";
      if (copyBtn) copyBtn.style.display = "none";
      if (recheckBtn) recheckBtn.style.display = "none";
    } else {
      hideAntigravitySetupCard(container);
    }
    if (
      snapshot.status === "not_installed" ||
      snapshot.status === "need_login"
    ) {
      if (recheckBtn) recheckBtn.style.display = "inline-flex";
    }
  };

  const onToggleClick = async (): Promise<void> => {
    if (service.isAntigravityModeEnabled()) {
      service.setEngineMode("api");
      hideAntigravitySetupCard(container);
      onModeOrModelsChanged();
      return;
    }

    const existing = service.getSnapshot();
    if (existing.status === "ready") {
      service.setEngineMode("antigravity");
      hideAntigravitySetupCard(container);
      onModeOrModelsChanged();
      void service.ensureEnvironmentChecked();
      return;
    }

    showAntigravitySetupCard(container);

    const snapshot = await (existing.status === "checking"
      ? service.ensureEnvironmentChecked()
      : service.refreshEnvironment({ force: true }));
    if (snapshot.status === "ready") {
      service.setEngineMode("antigravity");
      hideAntigravitySetupCard(container);
      onModeOrModelsChanged();
      return;
    }

    renderState(snapshot);
    showAntigravitySetupCard(container);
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
          service.setEngineMode("antigravity");
          hideAntigravitySetupCard(container);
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

    // Confirm before running the official installer script
    const command = service.getInstallCommand();
    const confirmMsg = getString("chat-antigravity-install-confirm", {
      args: { command },
    });
    const win = (typeof Zotero !== "undefined"
      ? Zotero.getMainWindow()
      : null) as unknown as mozIDOMWindowProxy;
    if (
      typeof Services !== "undefined" &&
      Services.prompt?.confirm &&
      !Services.prompt.confirm(
        win,
        getString("chat-antigravity-setup-title"),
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
      if (res.snapshot.status === "ready") {
        service.setEngineMode("antigravity");
        hideAntigravitySetupCard(container);
        onModeOrModelsChanged();
      } else if (!res.success && res.errorMessage) {
        appendLog(`Error: ${res.errorMessage}`);
      }
    } finally {
      busy = false;
      renderState(service.getSnapshot());
    }
  };

  const onCopyClick = (): void => {
    const command = service.getInstallCommand();
    if (copyTextToClipboard(command) && copyBtn) {
      const prev = copyBtn.textContent;
      copyBtn.textContent = getString("chat-antigravity-copied-cmd");
      setTimeout(() => {
        if (copyBtn) copyBtn.textContent = prev;
      }, 1800);
    }
  };

  const onRecheckClick = async (): Promise<void> => {
    if (busy) return;
    const next = await service.refreshEnvironment({ force: true });
    renderState(next);
    if (next.status === "ready") {
      service.setEngineMode("antigravity");
      hideAntigravitySetupCard(container);
      onModeOrModelsChanged();
    }
  };

  const onSettingsClick = (): void => {
    openAntigravitySettings();
  };

  const onCloseClick = (): void => {
    if (busy) {
      service.cancelActiveSetupOperation();
    }
    hideAntigravitySetupCard(container);
  };

  const onToggleEnter = (): void => {
    hoveringToggle = true;
    applyToggleAppearance(
      service.isAntigravityModeEnabled(),
      service.getSnapshot(),
    );
  };

  const onToggleLeave = (): void => {
    hoveringToggle = false;
    applyToggleAppearance(
      service.isAntigravityModeEnabled(),
      service.getSnapshot(),
    );
  };

  toggleBtn?.addEventListener("click", onToggleClick);
  toggleBtn?.addEventListener("mouseenter", onToggleEnter);
  toggleBtn?.addEventListener("mouseleave", onToggleLeave);
  primaryBtn?.addEventListener("click", onPrimaryClick);
  copyBtn?.addEventListener("click", onCopyClick);
  recheckBtn?.addEventListener("click", onRecheckClick);
  settingsBtn?.addEventListener("click", onSettingsClick);
  closeBtn?.addEventListener("click", onCloseClick);

  const unsubSnapshot = service.subscribeSnapshot((snap) => {
    renderState(snap);
    if (
      service.isAntigravityModeEnabled() &&
      snap.status !== "ready" &&
      snap.status !== "checking"
    ) {
      showAntigravitySetupCard(container);
    }
    onModeOrModelsChanged();
  });
  const unsubMode = service.subscribeMode(() => {
    renderState(service.getSnapshot());
    onModeOrModelsChanged();
  });

  renderState(service.getSnapshot());
  if (service.isAntigravityModeEnabled()) {
    void service.ensureEnvironmentChecked();
  }

  return () => {
    toggleBtn?.removeEventListener("click", onToggleClick);
    toggleBtn?.removeEventListener("mouseenter", onToggleEnter);
    toggleBtn?.removeEventListener("mouseleave", onToggleLeave);
    primaryBtn?.removeEventListener("click", onPrimaryClick);
    copyBtn?.removeEventListener("click", onCopyClick);
    recheckBtn?.removeEventListener("click", onRecheckClick);
    settingsBtn?.removeEventListener("click", onSettingsClick);
    closeBtn?.removeEventListener("click", onCloseClick);
    unsubSnapshot();
    unsubMode();
    if (setupCard) {
      setupCard.style.display = "none";
    }
  };
}

export function getAntigravityModelSelectorSummary(): string {
  const service = getAntigravityService();
  const snap = service.getSnapshot();
  const selectedId = service.getSelectedModelId();
  const matched = snap.models.find((m) => m.modelId === selectedId);
  const label = matched?.name || selectedId;
  return label ? `Antigravity · ${label}` : "Antigravity";
}

export function populateAntigravityModelDropdown(
  container: HTMLElement,
  dropdown: HTMLElement,
  onSelected: () => void,
): void {
  const doc = container.ownerDocument!;
  const theme = getCurrentTheme();
  const service = getAntigravityService();
  const snap = service.getSnapshot();
  const selectedId = service.getSelectedModelId();

  dropdown.textContent = "";
  dropdown.style.overflowX = "hidden";
  dropdown.style.overflowY = "hidden";

  const wrapper = createElement(doc, "div", {
    display: "flex",
    flexDirection: "column",
    maxHeight: "inherit",
    minHeight: "0",
  });

  const list = createElement(
    doc,
    "div",
    {
      minHeight: "0",
      overflowY: "auto",
      overflowX: "hidden",
      flex: "1 1 auto",
    },
    { id: "chat-model-dropdown-list" },
  );

  const header = createElement(doc, "div", {
    padding: "8px 12px",
    fontSize: "11px",
    fontWeight: "600",
    color: theme.textMuted,
    background: theme.buttonBg,
    borderBottom: `1px solid ${theme.borderColor}`,
    letterSpacing: "0.4px",
  });
  header.textContent = snap.version
    ? `Antigravity (${snap.version})`
    : "Antigravity";
  list.appendChild(header);

  if (snap.models.length === 0) {
    const empty = createElement(doc, "div", {
      padding: "10px 12px",
      fontSize: "12px",
      color: theme.textMuted,
    });
    empty.textContent =
      snap.status === "ready"
        ? getString("chat-antigravity-default-model")
        : getString("chat-antigravity-not-ready");
    list.appendChild(empty);
  } else {
    for (const model of snap.models) {
      const isCurrent = model.modelId === selectedId;
      const item = createElement(doc, "div", {
        padding: "8px 12px",
        fontSize: "12px",
        color: isCurrent ? theme.inputFocusBorderColor : theme.textPrimary,
        cursor: "pointer",
        background: isCurrent ? theme.dropdownItemHoverBg : "transparent",
        display: "flex",
        alignItems: "center",
        gap: "8px",
      });
      if (isCurrent) {
        const check = createElement(doc, "span", {
          color: theme.inputFocusBorderColor,
          fontWeight: "bold",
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
      item.addEventListener("click", () => {
        service.setSelectedModelId(model.modelId);
        onSelected();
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

  const refreshBtn = createElement(doc, "button", {
    border: "none",
    background: "transparent",
    color: theme.textSecondary,
    fontSize: "11px",
    cursor: "pointer",
    padding: "2px 4px",
  });
  refreshBtn.textContent = getString("chat-antigravity-refresh-models");
  refreshBtn.addEventListener("click", async () => {
    await service.refreshEnvironment({ force: true });
    populateAntigravityModelDropdown(container, dropdown, onSelected);
  });

  const settingsBtn = createElement(doc, "button", {
    border: "none",
    background: "transparent",
    color: theme.inputFocusBorderColor,
    fontSize: "11px",
    cursor: "pointer",
    padding: "2px 4px",
  });
  settingsBtn.textContent = getString("chat-antigravity-open-settings-btn");
  settingsBtn.addEventListener("click", () => {
    onSelected();
    openAntigravitySettings();
  });

  footer.appendChild(refreshBtn);
  footer.appendChild(settingsBtn);
  wrapper.appendChild(footer);
  dropdown.appendChild(wrapper);
}
