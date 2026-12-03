import { registerAntigravityPrefsScripts } from "./AntigravitySettingsUI";
import { registerCodexPrefsScripts } from "./CodexSettingsUI";

export const EXTERNAL_AGENT_IDS = ["antigravity", "codex"] as const;

export type ExternalAgentId = (typeof EXTERNAL_AGENT_IDS)[number];

const DEFAULT_EXTERNAL_AGENT: ExternalAgentId = "antigravity";
const LAST_EXTERNAL_AGENT_STORAGE_KEY = "paperchat.prefs.lastExternalAgent";
const EXTERNAL_AGENT_ID_SET = new Set<string>(EXTERNAL_AGENT_IDS);
const EXTERNAL_AGENTS_BOUND = Symbol("paperchat.externalAgentsPrefsBound");

function isExternalAgentId(value: string | null): value is ExternalAgentId {
  return Boolean(value && EXTERNAL_AGENT_ID_SET.has(value));
}

function getStoredExternalAgent(doc: Document): ExternalAgentId | null {
  try {
    const stored =
      doc.defaultView?.sessionStorage.getItem(
        LAST_EXTERNAL_AGENT_STORAGE_KEY,
      ) ?? null;
    return isExternalAgentId(stored) ? stored : null;
  } catch {
    return null;
  }
}

function storeExternalAgent(doc: Document, agentId: ExternalAgentId): void {
  try {
    doc.defaultView?.sessionStorage.setItem(
      LAST_EXTERNAL_AGENT_STORAGE_KEY,
      agentId,
    );
  } catch {
    // Ignore storage failures in restricted contexts.
  }
}

function asHtmlElement(node: Node | null | undefined): HTMLElement | null {
  if (!node) return null;
  const el = node as HTMLElement;
  return typeof el.getAttribute === "function" ? el : null;
}

export function showExternalAgentTab(
  doc: Document,
  agentId: ExternalAgentId,
): void {
  const section = doc.getElementById("pref-section-external-agents");
  const tabList = doc.getElementById("pref-external-agents-tabs");
  if (!section || !tabList) {
    return;
  }

  for (const node of Array.from(
    tabList.querySelectorAll("[data-external-agent]"),
  )) {
    const tab = asHtmlElement(node);
    if (!tab) continue;
    const id = tab.getAttribute("data-external-agent");
    const active = id === agentId;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-selected", active ? "true" : "false");
    tab.setAttribute("tabindex", active ? "0" : "-1");
  }

  for (const node of Array.from(
    section.querySelectorAll(".paperchat-external-agent-panel"),
  )) {
    const panel = asHtmlElement(node);
    if (!panel) continue;
    const id = panel.getAttribute("data-external-agent");
    const active = id === agentId;
    panel.hidden = !active;
    panel.classList.toggle("is-active", active);
  }

  storeExternalAgent(doc, agentId);
}

export async function registerExternalAgentsPrefsScripts(
  win: Window,
): Promise<void> {
  const doc = win.document;
  const tabList = doc.getElementById("pref-external-agents-tabs");

  if (
    tabList &&
    !(tabList as unknown as Record<symbol, boolean>)[EXTERNAL_AGENTS_BOUND]
  ) {
    (tabList as unknown as Record<symbol, boolean>)[EXTERNAL_AGENTS_BOUND] =
      true;
    tabList.addEventListener("click", (event) => {
      const target = (event.target as HTMLElement | null)?.closest(
        "[data-external-agent]",
      );
      if (!target || !tabList.contains(target)) {
        return;
      }
      const agentId = target.getAttribute("data-external-agent");
      if (!isExternalAgentId(agentId)) {
        return;
      }
      event.preventDefault();
      showExternalAgentTab(doc, agentId);
    });
  }

  showExternalAgentTab(
    doc,
    getStoredExternalAgent(doc) ?? DEFAULT_EXTERNAL_AGENT,
  );

  // Register individual external agent UI modules here as new CLI engines are added.
  await registerAntigravityPrefsScripts(win);
  await registerCodexPrefsScripts(win);
}
