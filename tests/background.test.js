const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash, webcrypto } = require("node:crypto");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { runInNewContext } = require("node:vm");

const source = readFileSync(path.join(__dirname, "..", "background.js"), "utf8");
const { keyForPage } = require("../ielts-generated-cache.js");

function installExtension(supportsOpen) {
  const listeners = {};
  const calls = [];
  const entries = {};
  const local = {};
  const listen = name => ({ addListener: callback => { listeners[name] = callback; } });
  const sidePanel = {
    async setPanelBehavior(options) { calls.push(["toggle", options.openPanelOnActionClick]); }
  };
  if (supportsOpen) sidePanel.open = async options => { calls.push(["open", options.windowId]); };

  const context = { crypto: webcrypto, TextEncoder, chrome: {
    action: { onClicked: listen("action") },
    contextMenus: {
      removeAll: callback => callback(),
      create: options => calls.push(["menu", options.id]),
      onClicked: listen("contextMenu")
    },
    runtime: { onInstalled: listen("install"), onMessage: listen("message"), getURL: file => "chrome-extension://fixture/" + file },
    storage: {
      session: { get: async key => ({ [key]: entries[key] }), set: async values => Object.assign(entries, values), remove: async key => { delete entries[key]; } },
      local: { get: async key => ({ [key]: local[key] }), set: async values => Object.assign(local, values) }
    },
    tabs: { onRemoved: listen("removeTab"), onUpdated: listen("updateTab") },
    sidePanel
  } };
  context.importScripts = file => runInNewContext(readFileSync(path.join(__dirname, "..", file), "utf8"), context);
  runInNewContext(source, context);
  listeners.install();
  return { listeners, calls, entries, local };
}

const commonMenus = [["menu", "add-selection-to-anki"], ["menu", "clear-ielts-article-highlights"], ["menu", "clear-ielts-question-highlights"], ["menu", "clear-ielts-generated-questions"]];

test("the toolbar uses a normal action to grant activeTab before opening the side panel", () => {
  const { listeners, calls } = installExtension(true);
  listeners.action({ id: 42, windowId: 7 });
  assert.deepEqual(calls, [...commonMenus, ["toggle", false], ["open", 7]]);
});

test("floating practice is delivered only to its assigned tab and extension frame", async () => {
  const { listeners, entries } = installExtension(true);
  const id = "12345678-1234-1234-1234-123456789abc";
  const record = { id, floatingTabId: 42 };
  entries["ielts-floating:42"] = record;
  const request = { type: "ielts-floating-open", id };
  const sender = { tab: { id: 42 }, frameId: 1, url: `chrome-extension://fixture/ielts-practice.html?id=${id}&floating=1` };
  assert.equal(listeners.message(request, { ...sender, frameId: 0 }, assert.fail), undefined);
  assert.equal(listeners.message(request, { ...sender, url: "https://reading.example/" }, assert.fail), undefined);
  assert.equal(await new Promise(reply => listeners.message(request, { ...sender, tab: { id: 41 } }, reply)), null);
  assert.equal(await new Promise(reply => listeners.message(request, sender, reply)), record);
  listeners.removeTab(42);
  assert.equal(entries["ielts-floating:42"], undefined);
});

test("browsers without sidePanel.open keep the built-in toggle and use a page menu to grant clip access", () => {
  const { listeners, calls } = installExtension(false);
  assert.equal(listeners.action, undefined);
  assert.deepEqual(calls, [...commonMenus, ["menu", "grant-ielts-clip-access"], ["toggle", true]]);
});

test("the two page menus clear their own cached highlights and keep notes", async () => {
  const { listeners, entries, local } = installExtension(true);
  const url = "https://reading.example/essay";
  const articleKey = "ielts-page-marks:" + createHash("sha256").update(url).digest("hex");
  const questionKey = "ielts-question-marks:example";
  const sender = { tab: { id: 42 }, frameId: 0, url };
  assert.equal((await new Promise(reply => listeners.message({ type: "ielts-page-marks-open" }, sender, reply))).key, articleKey);
  await new Promise(reply => listeners.message({ type: "ielts-page-marks-change", field: "highlights", mark: { id: "article-highlight" } }, sender, reply));
  await new Promise(reply => listeners.message({ type: "ielts-page-marks-change", field: "notes", mark: { id: "article-note" } }, sender, reply));
  entries["ielts-marks-tab:42"] = { key: questionKey, url };
  local[questionKey] = { highlights: [[{ blockId: "question-prompt-1" }], [{ blockId: "paragraph-1" }]], notes: [{ id: "question-note" }] };

  await listeners.contextMenu({ menuItemId: "clear-ielts-question-highlights", pageUrl: `${url}/another-page` }, { id: 42 });
  assert.equal(local[questionKey].highlights.length, 2);
  await listeners.contextMenu({ menuItemId: "clear-ielts-article-highlights", pageUrl: url }, { id: 42 });
  assert.equal(local[articleKey].highlights.length, 0);
  assert.equal(local[articleKey].notes[0].id, "article-note");
  assert.equal(local[questionKey].highlights[0][0].blockId, "question-prompt-1");
  await listeners.contextMenu({ menuItemId: "clear-ielts-question-highlights", pageUrl: url }, { id: 42 });
  assert.equal(local[questionKey].highlights.length, 0);
  assert.equal(local[questionKey].notes[0].id, "question-note");
});

test("clearing a page's generated questions rejects old writes and preserves annotation caches", async () => {
  const { listeners, local } = installExtension(true);
  const url = "https://reading.example/essay";
  const key = await keyForPage(url);
  const sender = { url: "chrome-extension://fixture/sidepanel.html" };
  const fingerprint = "a".repeat(64);
  const article = { title: "Example", blocks: [], sourceUrl: url };
  const direct = { type: "direct", revision: "", fingerprint, article, count: 12, duration: 0, groups: [{ type: "facts" }] };
  const send = change => new Promise(reply => listeners.message({ type: "ielts-generated-change", key, change }, sender, reply));
  await send(direct);
  await send({ ...direct, type: "plan", plan: [{ type: "facts", count: 4, group: null }] });
  await send({ ...direct, type: "row", row: { type: "facts", count: 4, group: { type: "facts" }, approved: true } });
  await send({ ...direct, count: 8 });
  assert.equal(local[key].clips[fingerprint].variants[12].plan[0].approved, true);
  assert.equal(local[key].clips[fingerprint].variants[12].directGroups[0].type, "facts");
  assert.equal(local[key].clips[fingerprint].variants[8].directGroups[0].type, "facts");
  local["ielts-question-marks:example"] = { notes: [{ id: "keep" }] };
  await listeners.contextMenu({ menuItemId: "clear-ielts-generated-questions", pageUrl: url }, { id: 42 });
  assert.equal(local[key].latest, undefined);
  assert.equal(Object.keys(local[key].clips).length, 0);
  assert.equal(await send(direct), null);
  assert.equal(local["ielts-question-marks:example"].notes[0].id, "keep");
  assert.equal((await send({ ...direct, revision: local[key].revision })).latest, fingerprint);
});
