"use strict";

// A second button in the PDF reader's side bar opens the regular ChatGPT website in its own view, next to
// Noctua Chat. It is a plain browser pane: ChatGPT sees nothing of the library, and Noctua sees nothing of
// ChatGPT. Sign-in lives in Zotero's own profile, like any other web page opened inside Zotero.
//
// Same approach as NoctuaReaderChat: add a button and a deck panel to Zotero's reader side bar, and do
// nothing if the expected elements are missing. One browser is shared by every reader tab, so the
// conversation stays put when switching papers.
//
// The "Attach paper" button hands the open paper's file to the page the way a person would choose it in
// the file dialog: a script inside the page builds a File and puts it into ChatGPT's own file input, then
// fires the input/change events. (Page scripts cannot be reached from Zotero's UI directly, so it travels
// as a base64 string through the browser's message manager.)
var NoctuaWebChat = {
  URL: "https://chatgpt.com/",
  MAX_BYTES: 50 * 1024 * 1024,
  // Runs inside the web page's process. ChatGPT has several file inputs (photos, camera, files): pick the
  // one that takes any file, else one that lists the file's type, never an image-only input.
  FRAME_SCRIPT: `
    addMessageListener("noctua:attach", ({data}) => {
      const result = {};
      try {
        const inputs = [...content.document.querySelectorAll('input[type="file"]')].filter(i => !i.disabled);
        const accepts = i => (i.getAttribute("accept") || "").toLowerCase();
        const fits = i => { const a = accepts(i); return !a || a.includes(data.type.toLowerCase()) || a.includes("." + data.ext); };
        const input = inputs.find(i => !accepts(i)) || inputs.find(fits);
        if (!input) result.error = inputs.length ? "ChatGPT's file box does not take this file type" : "no-input";
        else {
          const bin = content.atob(data.b64), bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          const blob = Cu.cloneInto([Cu.cloneInto(bytes, content)], content);
          const transfer = new content.DataTransfer();
          transfer.items.add(new content.File(blob, data.name, {type: data.type}));
          input.files = transfer.files;
          input.dispatchEvent(new content.Event("input", {bubbles: true, composed: true}));
          input.dispatchEvent(new content.Event("change", {bubbles: true}));
          result.ok = true;
        }
      } catch (error) { result.error = String(error); }
      sendAsyncMessage("noctua:attach-result", result);
    });`,
  // Pages inside a browser pane cannot open new windows, so a link such as a citation (target=_blank) would do
  // nothing. Links that leave ChatGPT go to the computer's default browser instead; links inside ChatGPT and
  // its sign-in (same site, same tab) stay in the pane.
  INTERNAL_HOSTS: /(^|\.)(chatgpt\.com|openai\.com)$/i,
  LINK_SCRIPT: `
    (() => {
      const INTERNAL = new RegExp("__INTERNAL__", "i");
      const handle = event => {
        if (event.button > 1 || event.defaultPrevented) return;
        const anchor = event.target?.closest?.("a[href]");
        if (!anchor) return;
        let url;
        try { url = new content.URL(anchor.href); } catch (_) { return; }
        if (url.protocol !== "http:" && url.protocol !== "https:") return;
        const newTab = event.button === 1 || event.ctrlKey || event.metaKey || event.shiftKey || (anchor.target && anchor.target !== "_self");
        if (!newTab && INTERNAL.test(url.hostname)) return;
        event.preventDefault();
        event.stopPropagation();
        sendAsyncMessage("noctua:open-link", {url: url.href});
      };
      addEventListener("click", handle, true);
      addEventListener("auxclick", handle, true);
    })();`,
  toBase64(bytes, btoa) {
    let text = "";
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    return btoa(text);
  },
  install({window, Zotero, IOUtils, icon, darkIcon, title, paper = () => null, openURL = url => Zotero.launchURL(url), url = NoctuaWebChat.URL}) {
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

    // A thin bar above the page: attach the open paper, and say what happened.
    const bar = doc.createElementNS(HTML, "div");
    bar.style.cssText = "display:flex;align-items:center;gap:8px;padding:4px 8px;border-bottom:1px solid var(--fill-quinary,#0000001a);font-size:12px";
    const attach = doc.createElementNS(HTML, "button");
    attach.textContent = "Attach paper";
    attach.title = "Put the open paper's file into ChatGPT's message box";
    const status = doc.createElementNS(HTML, "span");
    status.setAttribute("role", "status");
    status.style.cssText = "overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--fill-secondary,#777)";
    bar.append(attach, status);
    view.append(bar);

    // The browser is created on first use, so nothing loads until the button is pressed.
    let browser = null, prepared = null;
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
      // The message manager can appear only once the page's process exists, so try now and again then.
      const target = browser;
      target.addEventListener("XULFrameLoaderCreated", () => { if (browser === target) prepare(target); });
      target.setAttribute("src", url);
      try { prepare(target); } catch (_) {}
      return browser;
    }

    // Loads the page scripts into the browser's current message manager and listens for links that leave the
    // pane. A browser that moves to another process (as the page loads) gets a new message manager, so this
    // runs again for each one; it reports whether it just loaded them.
    function prepare(target) {
      const manager = target.messageManager;
      if (!manager) return null;
      if (prepared === manager) return false;
      prepared = manager;
      const code = NoctuaWebChat.FRAME_SCRIPT + NoctuaWebChat.LINK_SCRIPT.replace("__INTERNAL__", () => NoctuaWebChat.INTERNAL_HOSTS.source.replace(/\\/g, "\\\\"));
      manager.addMessageListener("noctua:open-link", {receiveMessage(message) {
        const link = String(message.data?.url || "");
        if (/^https?:\/\//i.test(link)) { try { openURL(link); } catch (error) { Zotero.logError(error); } }
      }});
      manager.loadFrameScript("data:application/javascript;charset=utf-8," + encodeURIComponent(code), true);
      return true;
    }

    // Returns the page's reply to one attach request.
    async function sendFile(target, payload) {
      const fresh = prepare(target);
      if (fresh === null) throw new Error("The ChatGPT page is not ready yet");
      if (fresh) await new Promise(resolve => window.setTimeout(resolve, 500));
      const manager = target.messageManager;
      return new Promise((resolve, reject) => {
        let timer = null;
        const listener = {receiveMessage(message) { window.clearTimeout(timer); manager.removeMessageListener("noctua:attach-result", listener); resolve(message.data); }};
        manager.addMessageListener("noctua:attach-result", listener);
        timer = window.setTimeout(() => { manager.removeMessageListener("noctua:attach-result", listener); reject(new Error("The ChatGPT page did not answer")); }, 15000);
        manager.sendAsyncMessage("noctua:attach", payload);
      });
    }

    let busy = false;
    async function attachPaper() {
      if (busy) return;
      busy = true;
      status.textContent = "";
      try {
        const item = paper();
        if (!item) throw new Error("Open a paper in the reader first");
        const path = await item.getFilePathAsync();
        if (!path) throw new Error("The paper's file is missing");
        const bytes = await IOUtils.read(path);
        if (bytes.length > NoctuaWebChat.MAX_BYTES) throw new Error("The file is too large to attach (over 50 MB)");
        const name = String(path).split(/[\\/]/).pop();
        const reply = await sendFile(ensureBrowser(), {
          b64: NoctuaWebChat.toBase64(bytes, window.btoa.bind(window)), name,
          type: item.attachmentContentType || "application/octet-stream", ext: name.split(".").pop().toLowerCase()});
        if (reply?.ok) status.textContent = "Attached " + name;
        else status.textContent = reply?.error === "no-input" ? "ChatGPT's page has no file box yet. Wait for it to load, or sign in." : (reply?.error || "Could not attach the file");
      } catch (error) {
        status.textContent = error.message || String(error);
        Zotero.debug("Noctua web chat: " + error);
      } finally { busy = false; }
    }
    attach.addEventListener("click", attachPaper);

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
      show, hide, button, view, wrapper, attachPaper, attach, status,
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
