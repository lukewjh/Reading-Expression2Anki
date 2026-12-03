(() => {
  if (globalThis.IeltsPageAnnotations) return;

  const highlightName = "ielts-reading-highlight";
  const noteName = "ielts-reading-note";
  const excluded = "script, style, noscript, template, button, select, textarea, input, [contenteditable], [hidden], [aria-hidden='true']";
  let cacheKey;
  let enabled = false;
  let cache = { highlights: [], notes: [] };
  let selection;
  let editing;
  let menu;
  let form;
  let noteInput;
  let excerpt;
  let removeNote;
  let pins;
  let noteRanges = [];
  let drawing = 0;
  let selecting = false;

  function button(label, listener) {
    const control = document.createElement("button");
    control.type = "button";
    control.textContent = label;
    control.addEventListener("click", listener);
    return control;
  }

  function createControls() {
    const host = document.createElement("div");
    host.style.cssText = "all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important";
    const shadow = host.attachShadow({ mode: "open" });
    const styles = new CSSStyleSheet();
    styles.replaceSync(`
      :host { font: 13px/1.45 system-ui, sans-serif; color-scheme: light; }
      [hidden] { display: none !important; }
      .popover, .note-pin { position: absolute; pointer-events: auto; box-sizing: border-box; color: #192338; }
      .popover { background: #fff; border: 1px solid #a8b9d1; border-radius: 8px; padding: 6px;
        box-shadow: 0 6px 20px #19233826; max-width: calc(100vw - 16px); }
      .toolbar, .note-actions { display: flex; flex-wrap: wrap; gap: 5px; }
      button { min-height: 30px; padding: 3px 8px; border: 1px solid #bac9db; border-radius: 5px;
        background: #fff; color: inherit; font: inherit; cursor: pointer; }
      button:hover { border-color: #668ec4; }
      button:focus-visible, textarea:focus-visible { outline: 2px solid #2466ad; outline-offset: 2px; }
      .highlight { background: #fff1b4; }
      .note, .note-pin { background: #e1efff; }
      .note-pin { min-height: 18px; width: 19px; padding: 0; font-size: 11px; line-height: 16px; color: #173f7c; }
      form { width: 290px; max-height: calc(100vh - 16px); overflow: auto; }
      blockquote { margin: 2px 2px 7px; padding-left: 6px; border-left: 2px solid #a9c9ed;
        overflow-wrap: anywhere; color: #43536a; }
      textarea { display: block; box-sizing: border-box; width: 100%; padding: 6px;
        border: 1px solid #a8b9d1; border-radius: 5px; resize: vertical; font: inherit; }
      .note-actions { justify-content: flex-end; margin-top: 6px; }
      .note-actions button[type='submit'] { background: #214f91; color: #fff; }
    `);
    shadow.adoptedStyleSheets = [styles];
    const pageStyles = new CSSStyleSheet();
    pageStyles.replaceSync(`
      ::highlight(${highlightName}) { background-color: #ffe58a; color: #241b0a; }
      ::highlight(${noteName}) { background-color: #c9e2ff; color: #162c48; }
    `);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, pageStyles];

    menu = document.createElement("div");
    menu.className = "popover toolbar";
    menu.setAttribute("role", "group");
    menu.setAttribute("aria-label", "文章标注");
    menu.hidden = true;
    const highlight = button("Highlight", () => {
      if (!selection) return;
      const { anchor } = selection;
      clearSelection();
      if (!cache.highlights.some(mark => mark.anchor.start === anchor.start && mark.anchor.quote === anchor.quote)) {
        change("highlights", { id: createId(), anchor });
      }
    });
    highlight.className = "highlight";
    const note = button("Notes", () => {
      if (selection) openNote({ id: createId(), anchor: selection.anchor }, selection.range);
    });
    note.className = "note";
    menu.addEventListener("mousedown", event => event.preventDefault());
    menu.append(highlight, note);

    form = document.createElement("form");
    form.className = "popover";
    form.setAttribute("role", "dialog");
    form.setAttribute("aria-label", "文章笔记");
    form.hidden = true;
    excerpt = document.createElement("blockquote");
    noteInput = document.createElement("textarea");
    noteInput.setAttribute("aria-label", "笔记内容");
    noteInput.rows = 3;
    noteInput.maxLength = 1500;
    noteInput.required = true;
    const actions = document.createElement("div");
    actions.className = "note-actions";
    removeNote = button("删除", async () => {
      const draft = editing;
      if (draft && await change("notes", draft.note, true) && editing === draft) closeNote();
    });
    const save = document.createElement("button");
    save.type = "submit";
    save.textContent = "保存";
    actions.append(removeNote, button("取消", closeNote), save);
    form.append(excerpt, noteInput, actions);
    noteInput.addEventListener("input", () => noteInput.setCustomValidity(""));
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const draft = editing;
      const text = noteInput.value.trim();
      if (!draft || !text) return;
      const saved = await change("notes", { ...draft.note, text });
      if (editing !== draft) return;
      if (saved) closeNote();
      else {
        noteInput.setCustomValidity("无法保存笔记，请稍后重试。");
        noteInput.reportValidity();
        noteInput.setCustomValidity("");
      }
    });
    pins = document.createElement("div");
    shadow.append(pins, menu, form);
    document.documentElement.append(host);

    document.addEventListener("pointerdown", event => {
      if (event.composedPath().includes(host)) return;
      selecting = event.button === 0;
      menu.hidden = true;
    });
    for (const type of ["pointerup", "pointercancel"]) {
      document.addEventListener(type, () => {
        if (!selecting) return;
        selecting = false;
        updateSelection();
      });
    }
    document.addEventListener("selectionchange", updateSelection);
    document.addEventListener("keydown", event => {
      if (event.key === "Escape" && (editing || !menu.hidden)) {
        event.preventDefault();
        event.stopPropagation();
        if (editing) closeNote();
        else clearSelection();
      }
    }, true);
    window.addEventListener("scroll", positionControls, { capture: true, passive: true });
    window.addEventListener("resize", positionControls);
    const observer = new MutationObserver(() => {
      if (cache.highlights.length || cache.notes.length) queueRender();
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  }

  function createId() {
    return Array.from(crypto.getRandomValues(new Uint32Array(4)), part => part.toString(16).padStart(8, "0")).join("");
  }

  function textIndex() {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: node => node.length && !node.parentElement?.closest(excluded)
        ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT
    });
    const parts = [];
    let offset = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      parts.push({ node, start: offset, end: offset + node.length });
      offset += node.length;
    }
    return { parts, text: parts.map(part => part.node.data).join("") };
  }

  function anchorSelection(range, { parts, text }) {
    const selected = parts.filter(part => range.intersectsNode(part.node));
    if (!selected.length) return null;
    const first = selected[0];
    const last = selected.at(-1);
    const start = first.start + (first.node === range.startContainer ? range.startOffset : 0);
    const end = last.node === range.endContainer ? last.start + range.endOffset : last.end;
    const quote = text.slice(start, end);
    if (!quote.trim() || quote.length > 5000) return null;
    return { start, quote, before: text.slice(Math.max(0, start - 32), start), after: text.slice(end, end + 32) };
  }

  function rangeFor({ start, quote, before, after }, { parts, text }) {
    if (!quote) return null;
    const contextMatches = position => text.slice(Math.max(0, position - before.length), position) === before &&
      text.slice(position + quote.length, position + quote.length + after.length) === after;
    if (text.slice(start, start + quote.length) !== quote || !contextMatches(start)) {
      start = text.indexOf(quote);
      if (start < 0) return null;
      if (text.indexOf(quote, start + 1) >= 0) {
        while (start >= 0 && !contextMatches(start)) start = text.indexOf(quote, start + 1);
        if (start < 0) return null;
      }
    }
    const end = start + quote.length;
    const first = parts.find(part => part.end > start);
    const last = parts.find(part => part.end >= end);
    if (!first || !last) return null;
    const range = new Range();
    range.setStart(first.node, start - first.start);
    range.setEnd(last.node, end - last.start);
    return range;
  }

  function updateSelection() {
    if (selecting || editing || !cacheKey || globalThis.IeltsClipper?.isEditing()) return;
    const current = window.getSelection();
    menu.hidden = true;
    selection = null;
    if (!current?.rangeCount || current.isCollapsed || !document.body.contains(current.anchorNode) ||
        !document.body.contains(current.focusNode)) return;
    const range = current.getRangeAt(0);
    if (range.toString().length > 5000) return;
    const anchor = anchorSelection(range, textIndex());
    if (!anchor) return;
    selection = { range: range.cloneRange(), anchor };
    positionControls();
  }

  function clearSelection() {
    selection = null;
    menu.hidden = true;
    window.getSelection()?.removeAllRanges();
  }

  function openNote(note, range) {
    editing = { note, range };
    clearSelection();
    excerpt.textContent = note.anchor.quote.replace(/\s+/g, " ").slice(0, 150);
    noteInput.value = note.text ?? "";
    removeNote.hidden = !note.text;
    form.hidden = false;
    positionControls();
    noteInput.focus({ preventScroll: true });
  }

  function closeNote() {
    editing = null;
    form.hidden = true;
  }

  async function change(field, mark, remove = false) {
    const result = await chrome.runtime.sendMessage({ type: "ielts-page-marks-change", field, mark, remove }).catch(() => null);
    return Boolean(result);
  }

  function queueRender() {
    if (drawing) return;
    drawing = requestAnimationFrame(() => {
      drawing = 0;
      const index = textIndex();
      const highlights = cache.highlights.map(mark => rangeFor(mark.anchor, index)).filter(Boolean);
      noteRanges = cache.notes.map(note => ({ note, range: rangeFor(note.anchor, index) })).filter(item => item.range);
      CSS.highlights.set(highlightName, new Highlight(...highlights));
      const noteHighlight = new Highlight(...noteRanges.map(item => item.range));
      noteHighlight.priority = 1;
      CSS.highlights.set(noteName, noteHighlight);
      pins.replaceChildren(...noteRanges.map(item => {
        item.pin = button("✎", () => openNote(item.note, item.range));
        item.pin.className = "note-pin";
        item.pin.setAttribute("aria-label", `打开笔记：${item.note.anchor.quote.slice(0, 45)}`);
        return item.pin;
      }));
      positionControls();
    });
  }

  function positionControls() {
    const visible = range => Array.from(range.getClientRects()).filter(rect =>
      rect.width && rect.height && rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth);
    const leftWithin = (left, width) => Math.max(8, Math.min(left, innerWidth - width - 8));
    const place = (popover, rect) => {
      const limit = innerHeight - popover.offsetHeight - 8;
      const below = rect.bottom + 6;
      popover.style.left = `${leftWithin(rect.left, popover.offsetWidth)}px`;
      popover.style.top = `${Math.max(8, Math.min(limit, below <= limit ? below : rect.top - popover.offsetHeight - 6))}px`;
    };
    for (const { range, pin } of noteRanges) {
      const rect = visible(range).at(-1);
      pin.hidden = !rect;
      if (rect) {
        pin.style.left = `${leftWithin(rect.right + 4, pin.offsetWidth)}px`;
        pin.style.top = `${Math.max(0, rect.top)}px`;
      }
    }
    if (editing) place(form, visible(editing.range).at(-1) ?? { left: 8, bottom: 8, top: 8 });
    else if (selection) {
      const rect = visible(selection.range).at(-1);
      menu.hidden = !rect;
      if (rect) place(menu, rect);
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes[cacheKey]) return;
    cache = changes[cacheKey].newValue ?? { highlights: [], notes: [] };
    queueRender();
  });

  globalThis.IeltsPageAnnotations = {
    async enable(expectedUrl) {
      if (!CSS.highlights || !document.body || (expectedUrl && location.href !== expectedUrl)) return false;
      const loaded = await chrome.runtime.sendMessage({ type: "ielts-page-marks-open" });
      if (!loaded?.key) return false;
      cacheKey = loaded.key;
      cache = loaded.cache ?? { highlights: [], notes: [] };
      if (!enabled) createControls();
      enabled = true;
      queueRender();
      return true;
    }
  };
})();
