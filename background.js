importScripts("ielts-generated-cache.js");

const CONTEXT_MENU_ID = "add-selection-to-anki";
const CLIP_ACCESS_MENU_ID = "grant-ielts-clip-access";
const PENDING_CAPTURE_KEY = "pendingCapture";
const FLOATING_PRACTICE_PREFIX = "ielts-floating:";
const ARTICLE_MARKS_TAB = "ielts-article-tab:";
const PRACTICE_MARKS_TAB = "ielts-marks-tab:";
const CLEAR_ARTICLE_MARKS = "clear-ielts-article-highlights";
const CLEAR_QUESTION_MARKS = "clear-ielts-question-highlights";
const CLEAR_GENERATED_QUESTIONS = "clear-ielts-generated-questions";
const canOpenSidePanel = typeof chrome.sidePanel.open === "function";
const markWrites = new Map();

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: CONTEXT_MENU_ID,
      title: "添加到 Anki",
      contexts: ["selection"]
    });
    for (const [id, title] of [[CLEAR_ARTICLE_MARKS, "清空文章划线"], [CLEAR_QUESTION_MARKS, "清空题目划线"],
      [CLEAR_GENERATED_QUESTIONS, "清空本页题目缓存"]]) {
      chrome.contextMenus.create({ id, title, contexts: ["page", "selection"], documentUrlPatterns: ["http://*/*", "https://*/*"] });
    }
    if (!canOpenSidePanel) {
      chrome.contextMenus.create({
        id: CLIP_ACCESS_MENU_ID,
        title: "授权 IELTS 剪藏此页",
        contexts: ["page"],
        documentUrlPatterns: ["http://*/*", "https://*/*"]
      });
    }
  });

  // The built-in side panel toggle skips activeTab. Run a normal action before opening the panel.
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: !canOpenSidePanel }).catch(() => {});
});

if (canOpenSidePanel) {
  chrome.action.onClicked.addListener(tab => {
    chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
    if (tab.id && /^https?:\/\//.test(tab.url ?? "")) restoreArticleMarks(tab.id, tab.url).catch(() => {});
  });
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type === "ielts-generated-change") {
    if (sender.url !== chrome.runtime.getURL("sidepanel.html") || !/^ielts-generated:[a-f0-9]{64}$/.test(message.key ?? "")) return;
    reviseLocalRecord(message.key, record => IeltsGeneratedCache.apply(record, message.change)).then(reply, () => reply(null));
    return true;
  }
  if (message?.type === "ielts-page-marks-open" || message?.type === "ielts-page-marks-change") {
    if (!sender.tab?.id || sender.frameId !== 0 || !/^https?:\/\//.test(sender.url ?? "")) return;
    handlePageMarks(message, sender).then(reply, () => reply(null));
    return true;
  }
  const id = message?.id;
  const tabId = sender.tab?.id;
  if (message?.type !== "ielts-floating-open" || !/^[a-f0-9-]{36}$/.test(id ?? "") ||
      !tabId || !sender.frameId || sender.url !== chrome.runtime.getURL(`ielts-practice.html?id=${id}&floating=1`)) return;

  const key = FLOATING_PRACTICE_PREFIX + tabId;
  chrome.storage.session.get(key).then(entries => {
    const practice = entries[key];
    reply(practice?.id === id ? practice : null);
  }, () => reply(null));
  return true;
});

chrome.tabs.onRemoved.addListener(tabId => {
  chrome.storage.session.remove(FLOATING_PRACTICE_PREFIX + tabId).catch(() => {});
  chrome.storage.session.remove([ARTICLE_MARKS_TAB + tabId, PRACTICE_MARKS_TAB + tabId]).catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status !== "complete") return;
  const key = ARTICLE_MARKS_TAB + tabId;
  chrome.storage.session.get(key).then(entries => {
    if (entries[key]) return restoreArticleMarks(tabId, entries[key]);
  }).catch(() => {});
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === CLEAR_GENERATED_QUESTIONS) {
    const url = info.pageUrl ?? tab?.url;
    if (!/^https?:\/\//.test(url ?? "")) return;
    const key = await IeltsGeneratedCache.keyForPage(url);
    await reviseLocalRecord(key, record => IeltsGeneratedCache.apply(record, { type: "clear", revision: crypto.randomUUID() })).catch(() => {});
    return;
  }
  if (tab?.id && [CLEAR_ARTICLE_MARKS, CLEAR_QUESTION_MARKS].includes(info.menuItemId)) {
    await clearReadingHighlights(tab.id, info.pageUrl ?? tab.url, info.menuItemId === CLEAR_ARTICLE_MARKS).catch(() => {});
    return;
  }
  if (info.menuItemId !== CONTEXT_MENU_ID || !tab?.id) {
    return;
  }

  // Open while the context-menu click still counts as a direct user gesture.
  // Waiting for selection extraction first can make Chrome reject sidePanel.open().
  try {
    await chrome.sidePanel.open({ tabId: tab.id });
  } catch (error) {
    // Selection capture still proceeds; the user can open the panel via the toolbar.
  }

  const fallbackExpression = (info.selectionText || "").trim();
  let capture = {
    expression: fallbackExpression,
    sentence: "",
    pageTitle: tab.title || "",
    pageUrl: info.pageUrl || tab.url || "",
    capturedAt: Date.now()
  };

  try {
    const frameResults = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: captureSelectionContext
    });

    const snapshots = frameResults
      .map((result) => result.result)
      .filter(Boolean);

    const matchingSnapshot = snapshots.find((snapshot) =>
      normalizeText(snapshot.expression) === normalizeText(fallbackExpression)
    ) || snapshots[0];

    if (matchingSnapshot) {
      capture = {
        ...capture,
        ...matchingSnapshot,
        expression: fallbackExpression || matchingSnapshot.expression
      };
    }
  } catch (error) {
    // Browser-protected pages and some PDF viewers do not allow script injection.
    // The context-menu selection remains usable as a safe fallback.
  }

  await chrome.storage.session.set({ [PENDING_CAPTURE_KEY]: capture });
  chrome.runtime.sendMessage({ type: "capture-updated", capture }).catch(() => {});
});

async function articleMarksKey(url) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(url));
  return "ielts-page-marks:" + Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function restoreArticleMarks(tabId, url) {
  const key = await articleMarksKey(url);
  const cache = (await chrome.storage.local.get(key))[key];
  if (!cache?.highlights.length && !cache?.notes.length) return;
  const target = { tabId };
  await chrome.scripting.executeScript({ target, files: ["ielts-page-annotations.js"] });
  await chrome.scripting.executeScript({ target, func: url => globalThis.IeltsPageAnnotations?.enable(url), args: [url] });
}

function reviseLocalRecord(key, update) {
  const previous = markWrites.get(key) ?? Promise.resolve();
  const write = previous.catch(() => {}).then(async () => {
    const cache = (await chrome.storage.local.get(key))[key];
    const next = update(cache);
    if (next) await chrome.storage.local.set({ [key]: next });
    return next;
  });
  markWrites.set(key, write);
  return write.finally(() => {
    if (markWrites.get(key) === write) markWrites.delete(key);
  });
}

async function handlePageMarks(message, sender) {
  const key = await articleMarksKey(sender.url);
  if (message.type === "ielts-page-marks-open") {
    await chrome.storage.session.set({ [ARTICLE_MARKS_TAB + sender.tab.id]: sender.url });
    return { key, cache: (await chrome.storage.local.get(key))[key] };
  }
  const { field, mark, remove } = message;
  if (!["highlights", "notes"].includes(field) || typeof mark?.id !== "string") return null;
  return reviseLocalRecord(key, (cache = { highlights: [], notes: [] }) => {
    const next = cache[field].filter(entry => entry.id !== mark.id);
    if (!remove) next.push(mark);
    return { ...cache, [field]: next };
  });
}

async function clearReadingHighlights(tabId, url, article) {
  if (article && /^https?:\/\//.test(url ?? "")) {
    const key = await articleMarksKey(url);
    await reviseLocalRecord(key, cache => cache && { ...cache, highlights: [] });
  }
  const tabKey = PRACTICE_MARKS_TAB + tabId;
  const entry = (await chrome.storage.session.get(tabKey))[tabKey];
  if (!entry?.key || (entry.url && entry.url !== url)) return;
  await reviseLocalRecord(entry.key, cache => cache && {
    ...cache,
    highlights: cache.highlights.filter(ranges => {
      const range = ranges[0];
      const passage = range?.number !== undefined || range?.blockId?.startsWith("paragraph-");
      return Boolean(passage) !== article;
    })
  });
}

function normalizeText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function captureSelectionContext() {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
    return null;
  }

  const expression = selection.toString().replace(/\s+/g, " ").trim();
  if (!expression) {
    return null;
  }

  const range = selection.getRangeAt(0);
  const commonNode = range.commonAncestorContainer;
  let element = commonNode.nodeType === Node.ELEMENT_NODE
    ? commonNode
    : commonNode.parentElement;

  if (!element) {
    return { expression, sentence: "" };
  }

  const preferredContainer = element.closest(
    "p, li, blockquote, figcaption, td, th, article, section"
  );
  element = preferredContainer || element;

  let contextText = (element.innerText || element.textContent || "")
    .replace(/\s+/g, " ")
    .trim();

  if (!contextText || contextText.length > 4000) {
    contextText = expression;
  }

  return {
    expression,
    sentence: findContainingSentence(contextText, expression),
    pageTitle: document.title || "",
    pageUrl: location.href
  };

  function findContainingSentence(text, selectedText) {
    const normalizedText = text.replace(/\s+/g, " ").trim();
    const normalizedSelection = selectedText.replace(/\s+/g, " ").trim();
    const index = normalizedText.toLocaleLowerCase().indexOf(
      normalizedSelection.toLocaleLowerCase()
    );

    if (index < 0) {
      return normalizedSelection;
    }

    const sentenceEndPattern = /[.!?。！？]/;
    let start = index;
    let end = index + normalizedSelection.length;

    while (start > 0 && !sentenceEndPattern.test(normalizedText[start - 1])) {
      start -= 1;
    }

    while (end < normalizedText.length && !sentenceEndPattern.test(normalizedText[end])) {
      end += 1;
    }

    if (end < normalizedText.length) {
      end += 1;
    }

    const sentence = normalizedText
      .slice(start, end)
      .replace(/^[\s“”‘’"']+|[\s“”‘’"']+$/g, "")
      .trim();

    return sentence || normalizedSelection;
  }
}
