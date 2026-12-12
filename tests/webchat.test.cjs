"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const webchat = require("../lib/webchat.js");

// A tiny stand-in for the reader side bar: just enough DOM for install() to add and remove its elements.
function node(tag) {
  const el = {tag, children: [], attrs: {}, listeners: {}, style: {}, classList: new Set(), isConnected: true,
    setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(type, fn) { this.listeners[type] = fn; }, removeEventListener(type) { delete this.listeners[type]; },
    append(...kids) { for (const k of kids) { k.parent = this; this.children.push(k); } },
    before(...kids) { const at = this.parent.children.indexOf(this); for (const k of kids) k.parent = this.parent; this.parent.children.splice(at, 0, ...kids); },
    remove() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); this.isConnected = false; },
    querySelector(sel) { return find(this, sel); }, contains(other) { return other === this || this.children.some(c => c.contains(other)); }};
  el.classList.toggle = (name, on) => (on ? el.classList.add(name) : el.classList.delete(name));
  el.classList.remove = name => el.classList.delete(name);
  return el;
}
function find(root, sel) {
  const cls = sel.startsWith(".") ? sel.slice(1) : null;
  for (const c of root.children) {
    if (cls && String(c.className || "").split(" ").includes(cls)) return c;
    const deep = find(c, sel); if (deep) return deep;
  }
  return null;
}
function fixture({withLocate = true} = {}) {
  const sidenav = node("sidenav"), deck = node("deck"), itemDeck = node("item-deck");
  const locateButton = node("div"); locateButton.dataset = {action: "locate"};
  const locate = node("div"); locate.append(locateButton); locateButton.parentElement = locate;
  sidenav.append(locate);
  sidenav.querySelector = sel => (sel.includes("locate") ? (withLocate ? locateButton : null) : find(sidenav, sel));
  deck.append(itemDeck); deck.selectedPanel = itemDeck;
  const ids = {"zotero-context-pane-sidenav": sidenav, "zotero-context-pane-deck": deck, "zotero-context-pane-item-deck": itemDeck};
  const doc = {getElementById: id => ids[id] || null, createElementNS: (_, tag) => node(tag), createXULElement: tag => node(tag)};
  const window = {document: doc, MutationObserver: class { observe() {} disconnect() {} }};
  const Zotero = {debug() {}};
  return {window, Zotero, sidenav, deck, itemDeck};
}

test("does nothing when the reader side bar is not there", () => {
  const f = fixture({withLocate: false});
  assert.equal(webchat.install({...f, icon: "i", title: "ChatGPT"}), null);
});

test("opens ChatGPT lazily, toggles the pane and cleans up", () => {
  const f = fixture();
  const handle = webchat.install({window: f.window, Zotero: f.Zotero, icon: "i", title: "ChatGPT"});
  assert.ok(handle);
  assert.equal(handle.browser, null, "nothing loads before the button is pressed");
  assert.equal(handle.button.attrs["aria-label"], "ChatGPT");
  handle.button.listeners.click();
  assert.equal(f.deck.selectedPanel, handle.view);
  assert.equal(handle.browser.attrs.src, "https://chatgpt.com/");
  assert.equal(handle.browser.attrs.type, "content");
  assert.ok(handle.wrapper.classList.has("highlight"));
  handle.button.listeners.click();
  assert.equal(f.deck.selectedPanel, f.itemDeck);
  assert.ok(!handle.wrapper.classList.has("highlight"));
  handle.button.listeners.click();
  handle.destroy();
  assert.equal(f.deck.selectedPanel, f.itemDeck);
  assert.ok(!f.deck.children.includes(handle.view));
});

test("another side bar button brings the item pane back", () => {
  const f = fixture();
  const handle = webchat.install({window: f.window, Zotero: f.Zotero, icon: "i", title: "ChatGPT"});
  handle.show();
  const other = node("div"); other.dataset = {pane: "info"};
  other.closest = () => other;
  f.sidenav.listeners.click({target: other});
  assert.equal(f.deck.selectedPanel, f.itemDeck);
});

test("base64 encoding matches Buffer for data larger than one chunk", () => {
  const bytes = Uint8Array.from({length: 20000}, (_, i) => (i * 7) % 256);
  assert.equal(webchat.toBase64(bytes, text => Buffer.from(text, "latin1").toString("base64")), Buffer.from(bytes).toString("base64"));
});

test("the page script prefers the any-file input over image-only ones", () => {
  // Evaluate the page script against a stub page to check input selection without a browser.
  const sent = [];
  let handler = null;
  const input = (accept, id) => ({disabled: false, id, getAttribute: () => accept, dispatchEvent() {}});
  const inputs = [input("image/*", "photos"), input("", "files"), input("image/*", "camera")];
  const content = {document: {querySelectorAll: () => inputs}, atob: x => Buffer.from(x, "base64").toString("latin1"),
    DataTransfer: class { constructor() { this.items = {add: file => { this.file = file; }}; } get files() { return [this.file]; } },
    File: class { constructor(parts, name) { this.name = name; } }, Event: class {}};
  const Cu = {cloneInto: value => value};
  new Function("addMessageListener", "sendAsyncMessage", "content", "Cu", webchat.FRAME_SCRIPT)((_, fn) => { handler = fn; }, (_, data) => sent.push(data), content, Cu);
  handler({data: {b64: Buffer.from("hi").toString("base64"), name: "paper.pdf", type: "application/pdf", ext: "pdf"}});
  assert.deepEqual(sent[0], {ok: true});
  assert.equal(inputs[1].files[0].name, "paper.pdf");
  assert.equal(inputs[0].files, undefined);
  // Only image inputs: report instead of uploading.
  inputs.splice(1, 1);
  handler({data: {b64: "", name: "paper.pdf", type: "application/pdf", ext: "pdf"}});
  assert.match(sent[1].error, /does not take/);
});

test("links that leave ChatGPT are sent to the default browser, the rest stay in the pane", () => {
  const sent = [], handlers = {};
  const content = {URL};
  const code = webchat.LINK_SCRIPT.replace("__INTERNAL__", () => webchat.INTERNAL_HOSTS.source.replace(/\\/g, "\\\\"));
  new Function("sendAsyncMessage", "addEventListener", "content", code)((name, data) => sent.push(data.url), (type, fn) => { handlers[type] = fn; }, content);
  const click = (href, {target = "", button = 0, ctrlKey = false} = {}) => {
    const anchor = {href, target};
    const event = {button, ctrlKey, metaKey: false, shiftKey: false, defaultPrevented: false, prevented: false,
      target: {closest: () => anchor}, preventDefault() { this.prevented = true; }, stopPropagation() {}};
    handlers.click(event);
    return event.prevented;
  };
  assert.equal(click("https://arxiv.org/abs/2012.09811"), true);
  assert.equal(click("https://example.org/x", {target: "_blank"}), true);
  assert.equal(click("https://help.openai.com/a", {target: "_blank"}), true, "a new-tab link opens outside even on an OpenAI site");
  assert.equal(click("https://chatgpt.com/c/123"), false, "same-tab links inside ChatGPT stay");
  assert.equal(click("https://auth.openai.com/log-in"), false, "sign-in stays in the pane");
  assert.equal(click("https://notchatgpt.com/x"), true, "look-alike hosts are external");
  assert.equal(click("javascript:void(0)"), false);
  assert.equal(click("https://example.org/y", {button: 2}), false, "right click is left alone");
  assert.deepEqual(sent, ["https://arxiv.org/abs/2012.09811", "https://example.org/x", "https://help.openai.com/a", "https://notchatgpt.com/x"]);
});
