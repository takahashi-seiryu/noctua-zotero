"use strict";

// A second button in the PDF reader's side bar opens the regular ChatGPT website in its own view, next to
// Noctua Chat. It is a plain browser pane: ChatGPT sees nothing of the library, and Noctua sees nothing of
// ChatGPT. Sign-in lives in Zotero's own profile, like any other web page opened inside Zotero.
//
// Same approach as NoctuaReaderChat: add a button and a deck panel to Zotero's reader side bar, and do
// nothing if the expected elements are missing. One browser is shared by every reader tab, so the
// conversation stays put when switching papers.
var NoctuaWebChat = {
  URL: "https://chatgpt.com/",
  install({window, Zotero, icon, darkIcon, title, url = NoctuaWebChat.URL}) {
    const doc = window.document, HTML = "http://www.w3.org/1999/xhtml";
    const sidenav = doc.getElementById("zotero-context-pane-sidenav");
    const deck = doc.getElementById("zotero-context-pane-deck");
    const locate = sidenav?.querySelector('.btn[data-action="locate"]')?.parentElement;
    const itemDeck = doc.getElementById("zotero-context-pane-item-deck");
    if (!sidenav || !deck || !locate || !itemDeck || typeof doc.createXULElement !== "function") return null;

    const wrapper = doc.createElementNS(HTML, "div");
    wrapper.className = "pin-wrapper noctua-web-wrapper";
    const button = doc.createElementNS(HTML, "div");
    button.className = "btn";
    button.setAttribute("custom", "true");
    button.setAttribute("tabindex", "0");
    button.setAttribute("role", "tab");
    button.setAttribute("aria-label", title);
    button.title = title;
    button.style = `--custom-sidenav-icon-light: url('${icon}'); --custom-sidenav-icon-dark: url('${darkIcon || icon}');`;
    wrapper.append(button);
    // Directly after Noctua Chat when it is there, otherwise before Locate.
    const anchor = sidenav.querySelector(".noctua-chat-divider");
    if (anchor) anchor.before(wrapper); else locate.before(wrapper);

    const view = doc.createXULElement("vbox");
    view.id = "noctua-web-view";
    view.setAttribute("flex", "1");
    deck.append(view);

    // The browser is created on first use, so nothing loads until the button is pressed.
    let browser = null;
    function ensureBrowser() {
      if (browser?.isConnected) return browser;
      browser = doc.createXULElement("browser");
      browser.id = "noctua-web-browser";
      browser.setAttribute("type", "content");
      browser.setAttribute("remote", "true");
      browser.setAttribute("maychangeremoteness", "true");
      browser.setAttribute("disablehistory", "true");
      browser.setAttribute("flex", "1");
      browser.style.cssText = "flex:1;min-height:0;width:100%";
      view.append(browser);
      browser.setAttribute("src", url);
      return browser;
    }

    const active = () => deck.selectedPanel === view;
    // Zotero's own sidebar code also reacts to changes: stop watching instead of spinning the UI thread
    // if two parties ever ping-pong.
    let calls = 0, windowStart = Date.now(), tripped = false;
    function sync(reason = "sync") {
      if (tripped) return;
      if (Date.now() - windowStart > 1000) { calls = 0; windowStart = Date.now(); }
      if (++calls > 60) {
        tripped = true;
        try { deckWatch.disconnect(); } catch (_) {}
        Zotero.debug("Noctua web chat: watching stopped after a change loop (last: " + reason + ")");
        return;
      }
      const on = active();
      wrapper.classList.toggle("highlight", on);
      button.setAttribute("aria-selected", String(on));
      if (on) sidenav.querySelector(".highlight-notes-inactive")?.classList.remove("highlight");
    }

    function show() {
      try { if (window.ZoteroContextPane?.collapsed) window.ZoteroContextPane.collapsed = false; } catch (_) {}
      ensureBrowser();
      deck.selectedPanel = view;
      sync();
    }
    function hide() {
      deck.selectedPanel = itemDeck;
      sync();
      try { sidenav.render?.(); } catch (_) {}
    }
    const toggle = () => (active() ? hide() : show());
    button.addEventListener("click", toggle);
    button.addEventListener("keydown", event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); toggle(); } });

    // Another side bar button (Info, Abstract, Noctua Chat, ...) brings the item pane back first.
    const leave = event => {
      if (!active()) return;
      const target = event.target?.closest?.(".btn");
      if (!target || wrapper.contains(target) || target.dataset.action === "locate") return;
      deck.selectedPanel = itemDeck;
      try { itemDeck.getBoundingClientRect(); } catch (_) {}
      sync("leave");
    };
    sidenav.addEventListener("click", leave, true);

    const deckWatch = new window.MutationObserver(() => sync("deck"));
    deckWatch.observe(deck, {attributes: true, attributeFilter: ["selectedIndex"]});
    sync("install");

    return {
      get active() { return active(); },
      get browser() { return browser; },
      show, hide, button, view, wrapper,
      destroy() {
        deckWatch.disconnect();
        sidenav.removeEventListener("click", leave, true);
        if (active()) deck.selectedPanel = itemDeck;
        wrapper.remove(); view.remove();
        browser = null;
      }
    };
  }
};
if (typeof module !== "undefined") module.exports = NoctuaWebChat;
