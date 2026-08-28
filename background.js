const CONTEXT_MENU_ID = "add-selection-to-anki";
const PENDING_CAPTURE_KEY = "pendingCapture";

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: CONTEXT_MENU_ID,
      title: "添加到 Anki",
      contexts: ["selection"]
    });
  });

  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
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
