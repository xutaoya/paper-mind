export const MINERU_TOKEN_APPLY_URL = "https://mineru.net/apiManage/token";
export const EXA_API_KEY_APPLY_URL = "https://dashboard.exa.ai/api-keys";

const EXTERNAL_PREF_LINK_BOUND = Symbol("paperchat.externalPrefLinkBound");

export function bindExternalPrefLink(
  doc: Document,
  elementId: string,
  url: string,
): void {
  const button = doc.getElementById(elementId);
  if (!button) {
    return;
  }

  const guarded = button as unknown as Record<symbol, boolean>;
  if (guarded[EXTERNAL_PREF_LINK_BOUND]) {
    return;
  }
  guarded[EXTERNAL_PREF_LINK_BOUND] = true;

  const open = (event: Event) => {
    event.preventDefault();
    Zotero.launchURL(url);
  };

  button.addEventListener("click", open);
  button.addEventListener("command", open);
}
