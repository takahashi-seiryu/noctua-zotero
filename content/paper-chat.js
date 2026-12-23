"use strict";
// The assistant for reading a paper. It lives in Zotero's right-hand pane (next to the PDF reader), so it
// is a slim page of its own that reuses the note editor's chat panel. The host supplies the paper.
window.startPaperChat = function (host) {
  store.attach?.(host?.ui);
  NoctuaIcons.hydrate();
  const root = document.documentElement;
  const media = window.matchMedia?.("(prefers-color-scheme: dark)");
  const applyTheme = () => {
    let mode;
    try { mode = host?.appearance?.getTheme?.(); } catch (_) {}
    root.dataset.theme = NoctuaAppearance.resolve(NoctuaAppearance.normalize(mode), media);
  };
  applyTheme();
  media?.addEventListener("change", applyTheme);
  try { host?.appearance?.subscribe?.(applyTheme); } catch (_) {}
  const report = error => { try { host?.onError?.(error); } catch (_) {} };
  return NoctuaChat.mount({
    host, document, window, store, report, embedded: true,
    // The assistant reads the paper and may propose edits to the paper's notes; the host saves them in Zotero.
    snapshot: () => ({doc: {id: host.session.id}, stamp: ""}),
    apply: proposal => host.notes ? host.notes.apply(proposal) : false
  });
};
