/**
 * Preferences module
 */

import {
  initializePrefsUI,
  bindPrefEvents,
  refreshPrefsUI as refreshPrefsUIState,
} from "./PreferencesManager";
import { registerMineruPrefsScripts } from "./MinerUSettingsUI";
import { registerExaPrefsScripts } from "./ExaSettingsUI";
import { registerExternalAgentsPrefsScripts } from "./ExternalAgentsSettingsUI";
import { registerAboutFooterPrefsScripts } from "./AboutFooterUI";
import type { PrefsRefreshOptions } from "./types";

export async function registerPrefsScripts(_window: Window): Promise<void> {
  addon.data.prefs = {
    window: _window,
  };
  _window.addEventListener(
    "unload",
    () => {
      if (addon.data.prefs?.window === _window) {
        delete addon.data.prefs;
      }
    },
    { once: true },
  );

  try {
    registerAboutFooterPrefsScripts(_window);
  } catch (error) {
    ztoolkit.log(
      "[Preferences] Failed to initialize About footer prefs:",
      error,
    );
  }
  try {
    await registerExternalAgentsPrefsScripts(_window);
  } catch (error) {
    ztoolkit.log(
      "[Preferences] Failed to initialize External Agents prefs:",
      error,
    );
  }
  try {
    registerExaPrefsScripts(_window);
  } catch (error) {
    ztoolkit.log("[Preferences] Failed to initialize Exa prefs:", error);
  }
  try {
    await initializePrefsUI();
  } catch (error) {
    ztoolkit.log("[Preferences] Failed to initialize prefs UI:", error);
  }
  try {
    bindPrefEvents();
  } catch (error) {
    ztoolkit.log("[Preferences] Failed to bind prefs events:", error);
  }
  try {
    await registerMineruPrefsScripts(_window);
  } catch (error) {
    ztoolkit.log("[Preferences] Failed to initialize MinerU prefs:", error);
  }
}

export async function refreshPrefsUI(
  options?: PrefsRefreshOptions,
): Promise<void> {
  if (!addon.data.prefs?.window) {
    return;
  }

  await refreshPrefsUIState(options);
}

export function togglePaperChatNoticeUI(_window: Window): void {}
