import type { ChatSession } from "../../../types/chat";

type PanelTabs = Pick<_ZoteroTypes.Zotero_Tabs, "selectedID" | "getState">;

export type ReaderLookupTabs = {
  selectedID?: string;
  selectedType?: string;
  _getTab?: (tabId: string) => { tab?: _ZoteroTypes.TabInstance } | undefined;
  _tabs?: _ZoteroTypes.TabInstance[];
  getState?: () => _ZoteroTypes.TabInstance[];
};

export function isReaderTabType(type: string | null | undefined): boolean {
  return Boolean(type && (type === "reader" || type.startsWith("reader-")));
}

function getSelectedTabInstance(
  tabs: ReaderLookupTabs,
  selectedID: string,
): _ZoteroTypes.TabInstance | undefined {
  try {
    const direct = tabs._getTab?.(selectedID)?.tab;
    if (direct) return direct;
  } catch {
    // Ignore internal Zotero_Tabs lookup errors.
  }
  const fromList = tabs._tabs?.find((tab) => tab.id === selectedID);
  if (fromList) return fromList;
  try {
    return tabs.getState?.().find((tab) => tab.id === selectedID);
  } catch {
    return undefined;
  }
}

function toPositiveItemID(value: unknown): number | null {
  const numeric = typeof value === "number" ? value : Number(value);
  return Number.isInteger(numeric) && numeric > 0 ? numeric : null;
}

/**
 * Resolve the active reader tab's Zotero itemID even while the reader iframe is
 * still initializing (`reader-loading` / `reader-unloaded`) and
 * `Zotero.Reader.getByTabID(selectedID)` has not mounted yet.
 */
export function resolveActiveReaderItemID(
  tabs: ReaderLookupTabs | null | undefined,
  getReaderByTabID: (
    tabID: string,
  ) => { itemID?: number | null } | null | undefined,
): number | null {
  const selectedID = tabs?.selectedID;
  if (!tabs || !selectedID) return null;

  const reader = getReaderByTabID(selectedID);
  const fromReader = toPositiveItemID(reader?.itemID);
  if (fromReader !== null) return fromReader;

  const tab = getSelectedTabInstance(tabs, selectedID);
  const tabType = tab?.type ?? tabs.selectedType;
  if (!isReaderTabType(tabType)) return null;

  return toPositiveItemID(tab?.data?.itemID);
}

/** Select the conversation before publishing its composer context. */
export async function activatePanelTabSession(
  manager: {
    activateSessionForItem(item: Zotero.Item): Promise<ChatSession>;
    activateLibrarySession(): Promise<ChatSession>;
    getActiveSession(): ChatSession | null;
  },
  item: Zotero.Item | null,
  tabID: string | undefined,
  previousTabID: string | undefined,
  forceLibrary: boolean,
  preserveSession = false,
): Promise<ChatSession | null> {
  if (item) return manager.activateSessionForItem(item);
  if (preserveSession) return manager.getActiveSession();
  const switchedToLibrary =
    tabID === "zotero-pane" &&
    previousTabID !== undefined &&
    previousTabID !== tabID;
  if (forceLibrary || switchedToLibrary)
    return manager.activateLibrarySession();
  return manager.getActiveSession();
}

export function createPanelTabObserver(
  getTabs: () => PanelTabs | undefined,
  onLastReaderClosed: () => void,
  onTabChanged: () => void,
): { notify: (event: string) => void } {
  const hasReaders = (tabs: PanelTabs | undefined) =>
    tabs?.getState().some((tab) => isReaderTabType(tab.type)) ?? false;
  let hadReaderTabs = hasReaders(getTabs());

  return {
    notify(event) {
      const tabs = getTabs();
      if (!tabs) return;
      const hasReaderTabs = hasReaders(tabs);
      const lastReaderClosed =
        event === "close" &&
        hadReaderTabs &&
        !hasReaderTabs &&
        tabs.selectedID === "zotero-pane";

      // Zotero selects the next tab before removing the closing tab. Its async
      // observers may see that selection after removal; retain history until close.
      hadReaderTabs =
        event === "close" ? hasReaderTabs : hadReaderTabs || hasReaderTabs;
      if (lastReaderClosed) {
        onLastReaderClosed();
      } else {
        onTabChanged();
      }
    },
  };
}
