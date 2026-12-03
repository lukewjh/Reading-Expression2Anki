(() => {
  if (globalThis.IeltsClipper) return;

  const headingSelector = "h1,h2,h3,h4,h5,h6,[role='heading']";
  const blockSelector = `${headingSelector},p,li,blockquote,pre,dt,dd,figcaption`;
  const roleNames = { auto: "自动分类", title: "标题", subtitle: "副标题", body: "正文" };
  const normalize = node => (node.innerText ?? node.textContent).replace(/\s+/g, " ").trim();
  let saved;
  let editing;
  let layer;
  let markers;
  let selectionLayer;
  let toolbar;
  let summary;
  let continuous;
  let labelEditor;
  let labelChoice;
  const selectionMarkers = new Map();
  let animation;
  const emphasized = new Set();
  let emphasisTimer;

  function makeLayer() {
    if (layer?.isConnected) return;
    layer = document.createElement("div");
    layer.style.cssText = "all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important";
    const shadow = layer.attachShadow({ mode: "open" });
    const style = new CSSStyleSheet();
    style.replaceSync(`
      :host { color-scheme: light; font: 13px/1.4 system-ui, sans-serif; }
      .toolbar { position: absolute; bottom: 12px; right: 12px; max-width: calc(100vw - 24px);
        display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 9px 12px;
        box-sizing: border-box; border: 1px solid #9aafc8; border-radius: 8px; color: #192338;
        background: #fff; box-shadow: 0 3px 18px #19233826; pointer-events: auto; }
      [hidden] { display: none; }
      select, button { font: inherit; color: inherit; background: #fff; border: 1px solid #9aafc8;
        border-radius: 4px; min-height: 30px; padding: 2px 6px; }
      button { cursor: pointer; }
      button[aria-pressed='true'] { color: #fff; background: #236451; border-color: #236451; }
      .marker { position: absolute; box-sizing: border-box; min-width: 0; }
      .hover { outline: 2px dashed #2372c7; outline-offset: 2px; }
      .selected { outline: 2px solid #2372c7; outline-offset: 2px; }
      .selected.continuous { outline-color: #237760; }
      .emphasized { outline: 2px solid #237760; outline-offset: 2px; background: #43a98722; }
      .marker > span, .clip-badge { position: absolute; left: 0; bottom: 100%; padding: 1px 5px; border-radius: 3px;
        font-size: 11px; font-weight: 700; white-space: nowrap; color: #16375d; background: #e1efff; }
      .clip-badge { min-height: 19px; border: 0; color: #fff; background: #205b9c; pointer-events: auto; }
      .clip-badge::after { margin-left: 4px; content: "▾"; }
      .marker.badge-at-top .clip-badge { top: var(--clip-badge-top); bottom: auto; }
      .continuous .clip-badge { background: #236451; }
      .clip-badge:hover, .clip-badge[aria-expanded='true'] { background: #153b74; }
      .clip-badge:focus-visible { outline: 2px solid #12498d; outline-offset: 2px; }
      .label-editor { position: absolute; z-index: 1; width: min(290px, calc(100vw - 16px));
        box-sizing: border-box; padding: 10px; border: 1px solid #9aafc8; border-radius: 8px; color: #192338;
        background: #fff; box-shadow: 0 3px 18px #19233826; pointer-events: auto; }
      .label-editor label { display: grid; gap: 6px; font-weight: 650; }
      .label-editor select { width: 100%; font-weight: 400; }
      .label-editor-actions { display: flex; justify-content: flex-end; gap: 6px; margin-top: 8px; }
      .label-editor-actions button[type='submit'] { background: #205b9c; color: #fff; border-color: #205b9c; }
    `);
    shadow.adoptedStyleSheets = [style];
    markers = document.createElement("div");
    markers.setAttribute("aria-hidden", "true");
    selectionLayer = document.createElement("div");
    selectionMarkers.clear();
    toolbar = document.createElement("div");
    toolbar.className = "toolbar";
    toolbar.setAttribute("role", "group");
    toolbar.setAttribute("aria-label", "IELTS 文章剪藏");
    const label = document.createElement("label");
    label.textContent = "选段类型 ";
    const role = document.createElement("select");
    for (const [value, text] of Object.entries(roleNames)) role.add(new Option(text, value));
    role.addEventListener("change", () => { editing.role = role.value; });
    label.append(role);
    continuous = document.createElement("button");
    continuous.type = "button";
    continuous.textContent = "连续剪藏";
    continuous.title = "单按 Ctrl 或点击此按钮，可开启或关闭连续剪藏。";
    continuous.addEventListener("click", toggleContinuous);
    summary = document.createElement("span");
    summary.setAttribute("role", "status");
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "退出选段";
    cancel.addEventListener("click", cancelFromPage);
    toolbar.append(label, continuous, summary, cancel);
    labelEditor = document.createElement("form");
    labelEditor.className = "label-editor";
    labelEditor.setAttribute("role", "dialog");
    labelEditor.setAttribute("aria-label", "编辑剪藏标签");
    labelEditor.hidden = true;
    const choiceLabel = document.createElement("label");
    choiceLabel.textContent = "类型或段落";
    labelChoice = document.createElement("select");
    choiceLabel.append(labelChoice);
    const actions = document.createElement("div");
    actions.className = "label-editor-actions";
    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.textContent = "取消";
    dismiss.addEventListener("click", () => closeLabelEditor(true));
    const apply = document.createElement("button");
    apply.type = "submit";
    apply.textContent = "应用";
    actions.append(dismiss, apply);
    labelEditor.append(choiceLabel, actions);
    labelEditor.addEventListener("submit", applyLabel);
    shadow.append(markers, selectionLayer, toolbar, labelEditor);
    document.documentElement.append(layer);
  }

  function blockAt(target) {
    if (!(target instanceof Element) || target === layer || target.closest("input,button,select,textarea,[contenteditable]")) return null;
    const block = target.closest(blockSelector);
    if (block) return normalize(block) ? block : null;
    // Some publishers use divs with inline spans for article paragraphs.
    const plain = target.closest("div");
    return plain && !plain.querySelector(`${blockSelector},div,section,article`) && normalize(plain) ? plain : null;
  }

  function roleFor(node) {
    if (editing.role !== "auto") return editing.role;
    if (node.matches("h1,[role='heading'][aria-level='1']")) return "title";
    return node.matches(headingSelector) ? "subtitle" : "body";
  }

  function arrangeBlocks(selection) {
    const ordered = Array.from(selection).filter(([node]) => node.isConnected);
    ordered.sort(([first], [second]) => first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
    const blocks = [];
    const grouped = new Map();
    for (const [node, { role, group }] of ordered) {
      const existing = grouped.get(group);
      if (existing) {
        existing.nodes.push(node);
      } else {
        const block = { role, group, nodes: [node] };
        if (group) grouped.set(group, block);
        blocks.push(block);
      }
    }
    return blocks;
  }

  function updateSelectionSummary() {
    const count = editing.ordered.filter(block => block.role === "body").length;
    continuous.setAttribute("aria-pressed", String(Boolean(editing.activeGroup)));
    const state = editing.activeGroup ? "连续剪藏中 · " : "";
    summary.textContent = `${state}已选 ${count} 段正文`;
  }

  function toggleContinuous() {
    editing.activeGroup = editing.activeGroup ? null : Symbol();
    updateSelectionSummary();
    queueDraw();
  }

  function setRole(node, role, group) {
    if (role === "title") {
      for (const [previous, selection] of editing.selection) {
        if (previous === node || selection.role !== "title") continue;
        if (editing.selection.has(node)) editing.selection.set(previous, { role: "subtitle", group: null });
        else editing.selection.delete(previous);
      }
    }
    editing.selection.set(node, { role, group });
  }

  function selectionChanged() {
    editing.ordered = arrangeBlocks(editing.selection);
    updateSelectionSummary();
    queueDraw();
  }

  function openLabelEditor(node) {
    if (editing.labelNode === node) {
      closeLabelEditor(true);
      return;
    }
    closeLabelEditor();
    const selection = editing.selection.get(node);
    if (!selection || !node.isConnected) return;
    editing.labelNode = node;
    editing.destinations = editing.ordered.filter(block => block.role === "body");
    labelChoice.replaceChildren(new Option("标题", "title"), new Option("副标题", "subtitle"), new Option("正文 · 单独成段", "body"));
    let value = selection.role;
    for (const [index, block] of editing.destinations.entries()) {
      const paragraph = paragraphLetter(index);
      const option = `paragraph-${index}`;
      if (block.nodes.includes(node)) {
        if (block.group) {
          labelChoice.add(new Option(`正文 · ${paragraph} 段（当前）`, option));
          value = option;
        }
      } else {
        const excerpt = normalize(block.nodes[0]).slice(0, 42);
        labelChoice.add(new Option(`合并到 ${paragraph} 段 · ${excerpt}`, option));
      }
    }
    labelChoice.value = value;
    labelEditor.hidden = false;
    selectionMarkers.get(node).firstElementChild.setAttribute("aria-expanded", "true");
    positionLabelEditor();
    labelChoice.focus({ preventScroll: true });
  }

  function closeLabelEditor(restoreFocus = false) {
    const node = editing.labelNode;
    if (!node) return;
    const badge = selectionMarkers.get(node)?.firstElementChild;
    badge?.setAttribute("aria-expanded", "false");
    editing.labelNode = null;
    editing.destinations = [];
    labelEditor.hidden = true;
    if (restoreFocus) badge?.focus({ preventScroll: true });
  }

  function positionLabelEditor() {
    if (!editing.labelNode) return;
    const marker = selectionMarkers.get(editing.labelNode);
    if (!marker || marker.hidden) {
      closeLabelEditor();
      return;
    }
    const badge = marker.firstElementChild.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = labelEditor;
    const below = badge.bottom + 5;
    const top = below + height <= innerHeight - 8 ? below : badge.top - height - 5;
    labelEditor.style.left = `${Math.max(8, Math.min(badge.left, innerWidth - width - 8))}px`;
    labelEditor.style.top = `${Math.max(8, top)}px`;
  }

  function applyLabel(event) {
    event.preventDefault();
    const node = editing.labelNode;
    const value = labelChoice.value;
    if (!node || !value) return;
    if (value.startsWith("paragraph-")) {
      const destination = editing.destinations[Number(value.slice("paragraph-".length))];
      if (!destination.nodes.includes(node)) {
        const group = destination.group ?? Symbol();
        setRole(destination.nodes[0], "body", group);
        setRole(node, "body", group);
      }
    } else {
      setRole(node, value, null);
    }
    closeLabelEditor(true);
    selectionChanged();
  }

  function select(event) {
    const block = blockAt(event.target);
    if (!block) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!editing.selection.delete(block)) {
      const role = roleFor(block);
      setRole(block, role, role === "body" ? editing.activeGroup : null);
    }
    selectionChanged();
  }

  function hover(event) {
    const block = blockAt(event.target);
    if (editing.hover === block) return;
    editing.hover = block;
    queueDraw();
  }

  function queueDraw() {
    if (animation) return;
    animation = requestAnimationFrame(() => {
      animation = null;
      if (!layer?.isConnected) return;
      const shapes = [];
      if (editing) {
        let index = 0;
        const selected = new Set();
        for (const { role, group, nodes } of editing.ordered) {
          const label = role === "body" ? `正文 ${paragraphLetter(index++)}` : roleNames[role];
          for (const node of nodes) {
            if (!node.isConnected) continue;
            selected.add(node);
            drawSelectedMarker(node, label, group && group === editing.activeGroup);
          }
        }
        for (const [node, marker] of selectionMarkers) {
          if (selected.has(node)) continue;
          marker.remove();
          selectionMarkers.delete(node);
        }
        positionLabelEditor();
        if (editing.hover && !editing.selection.has(editing.hover)) addMarker(editing.hover, "hover");
      } else {
        for (const [index, block] of (saved?.body ?? []).entries()) {
          const label = paragraphLetter(index);
          for (const [fragmentIndex, { node }] of block.fragments.entries()) {
            const highlighted = emphasized.has(node);
            if (fragmentIndex === 0 || highlighted) addMarker(node, highlighted ? "emphasized" : "", label);
          }
        }
      }
      markers.replaceChildren(...shapes);

      function addMarker(node, className, label) {
        if (!node.isConnected) return;
        const rect = node.getBoundingClientRect();
        if (!visibleRect(rect)) return;
        const shape = document.createElement("div");
        shape.className = `marker ${className}`;
        positionMarker(shape, rect);
        if (label) {
          const badge = document.createElement("span");
          badge.textContent = label;
          shape.append(badge);
        }
        shapes.push(shape);
      }
    });
  }

  function visibleRect(rect) {
    return rect.width > 0 && rect.height > 0 && rect.bottom >= 0 && rect.top <= innerHeight;
  }

  function positionMarker(marker, { left, top, width, height }) {
    Object.assign(marker.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
  }

  function drawSelectedMarker(node, label, inActiveGroup) {
    let marker = selectionMarkers.get(node);
    const rect = node.getBoundingClientRect();
    if (!visibleRect(rect)) {
      if (marker) marker.hidden = true;
      return;
    }
    if (!marker) {
      marker = document.createElement("div");
      marker.className = "marker selected";
      const badge = document.createElement("button");
      badge.type = "button";
      badge.className = "clip-badge";
      badge.title = "修改类型或段落";
      badge.setAttribute("aria-haspopup", "dialog");
      badge.setAttribute("aria-expanded", "false");
      badge.addEventListener("click", () => openLabelEditor(node));
      badge.append(document.createElement("span"));
      marker.append(badge);
      selectionLayer.append(marker);
      selectionMarkers.set(node, marker);
    }
    const badge = marker.firstElementChild;
    if (badge.textContent !== label) {
      badge.firstElementChild.textContent = label;
      badge.setAttribute("aria-label", `编辑${label}`);
    }
    marker.hidden = false;
    marker.classList.toggle("continuous", Boolean(inActiveGroup));
    marker.classList.toggle("badge-at-top", rect.top < 20);
    marker.style.setProperty("--clip-badge-top", `${Math.max(0, -rect.top) + 3}px`);
    positionMarker(marker, rect);
  }

  function paragraphLetter(index) {
    return index < 26 ? String.fromCharCode(65 + index) : paragraphLetter(Math.floor(index / 26) - 1) + paragraphLetter(index % 26);
  }

  function onKeyDown(event) {
    if (event.key === "Control") {
      if (event.repeat) return;
      const otherModifier = event.altKey || event.shiftKey || event.metaKey;
      editing.controlKey = editing.controlKey || otherModifier ? null : event.code || "Control";
      return;
    }
    clearControlTap();
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (editing.labelNode) closeLabelEditor(true);
    else cancelFromPage();
  }

  function onKeyUp(event) {
    if (event.key !== "Control" || editing.controlKey !== (event.code || "Control")) return;
    clearControlTap();
    toggleContinuous();
  }

  function clearControlTap() {
    if (editing) editing.controlKey = null;
  }

  function onPointerDown(event) {
    clearControlTap();
    if (!event.composedPath().includes(layer)) closeLabelEditor();
  }

  function cancelFromPage() {
    const { id } = editing;
    stopEditing();
    chrome.runtime.sendMessage({ type: "ielts-clip-cancelled", id }).catch(() => {});
  }

  function stopEditing() {
    closeLabelEditor();
    editing = null;
    toolbar.hidden = true;
    selectionLayer.replaceChildren();
    selectionMarkers.clear();
    document.removeEventListener("click", select, true);
    document.removeEventListener("pointerover", hover, true);
    document.removeEventListener("pointerdown", onPointerDown, true);
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("keyup", onKeyUp, true);
    window.removeEventListener("blur", clearControlTap);
    window.removeEventListener("wheel", clearControlTap, true);
    if (!saved) releaseLayer();
    else queueDraw();
  }

  function releaseLayer() {
    layer.remove();
    window.removeEventListener("scroll", queueDraw, true);
    window.removeEventListener("resize", queueDraw);
  }

  function nodePath(node) {
    const path = [];
    for (let element = node; element !== document.documentElement; element = element.parentElement) {
      path.unshift(Array.prototype.indexOf.call(element.parentElement.children, element));
    }
    return path;
  }

  globalThis.IeltsClipper = {
    isEditing() {
      return Boolean(editing);
    },
    begin(id, previousId) {
      if (!/^https?:$/.test(location.protocol)) return false;
      if (editing) closeLabelEditor();
      if (saved?.url !== location.href) saved = null;
      makeLayer();
      const selection = saved && saved.id === previousId
        ? new Map(Array.from(saved.selection).filter(([node]) => node.isConnected && normalize(node)))
        : new Map();
      editing = { id, selection, ordered: arrangeBlocks(selection), role: "auto", activeGroup: null, hover: null, url: location.href };
      toolbar.querySelector("select").value = "auto";
      updateSelectionSummary();
      toolbar.hidden = false;
      document.addEventListener("click", select, true);
      document.addEventListener("pointerover", hover, true);
      document.addEventListener("pointerdown", onPointerDown, true);
      document.addEventListener("keydown", onKeyDown, true);
      document.addEventListener("keyup", onKeyUp, true);
      window.addEventListener("blur", clearControlTap);
      window.addEventListener("wheel", clearControlTap, { capture: true, passive: true });
      window.addEventListener("scroll", queueDraw, true);
      window.addEventListener("resize", queueDraw);
      queueDraw();
      return true;
    },
    toggleContinuous(id) {
      if (editing?.id === id && editing.url === location.href) toggleContinuous();
    },
    finish(id) {
      if (editing?.id !== id || editing.url !== location.href) return null;
      const blocks = arrangeBlocks(editing.selection)
        .map(({ role, nodes }) => {
          const fragments = nodes.map(node => ({ node, text: normalize(node) })).filter(fragment => fragment.text);
          return { role, fragments, text: fragments.map(fragment => fragment.text).join(" ") };
        })
        .filter(block => block.text);
      const body = blocks.filter(block => block.role === "body");
      if (!body.length) return { blocks: [] };
      saved = { id, selection: editing.selection, body, url: location.href };
      stopEditing();
      return {
        title: document.title, url: location.href,
        blocks: blocks.map(({ role, text, fragments }) => ({
          role, text, fragments: fragments.map(({ node, text }) => ({ path: nodePath(node), text }))
        }))
      };
    },
    restore(id, url, records) {
      if (editing || location.href !== url) return false;
      if (saved?.id === id && saved.url === url) return true;
      const selection = new Map();
      const body = [];
      let candidates;
      function findNode({ path, text }) {
        const anchored = path.reduce((parent, index) => parent?.children[index], document.documentElement);
        if (anchored && normalize(anchored) === text) return anchored;
        if (!candidates) {
          candidates = new Map();
          for (const node of document.querySelectorAll(blockSelector + ",div")) {
            if (node.matches("div") && node.querySelector(`${blockSelector},div,section,article`)) continue;
            const value = normalize(node);
            if (value) candidates.set(value, candidates.has(value) ? null : node);
          }
        }
        return candidates.get(text);
      }
      for (const { role, text, fragments } of records) {
        if (!fragments?.length) return false;
        const group = fragments.length > 1 ? Symbol() : null;
        const restored = [];
        for (const fragment of fragments) {
          const node = findNode(fragment);
          if (!node || selection.has(node)) return false;
          selection.set(node, { role, group });
          restored.push({ node, text: fragment.text });
        }
        if (role === "body") body.push({ role, text, fragments: restored });
      }
      if (!body.length) return false;
      saved = { id, selection, body, url };
      makeLayer();
      toolbar.hidden = true;
      window.addEventListener("scroll", queueDraw, true);
      window.addEventListener("resize", queueDraw);
      queueDraw();
      return true;
    },
    cancel(id) {
      if (editing?.id === id) stopEditing();
    },
    clear(id) {
      if (saved?.id !== id) return;
      saved = null;
      if (!editing) releaseLayer();
    },
    matches(id) {
      return saved?.id === id && saved.url === location.href;
    },
    locate(id, index, quote) {
      if (!this.matches(id)) return false;
      const block = saved.body[index];
      if (!block || block.fragments.some(({ node, text }) => !node.isConnected || normalize(node) !== text)) return false;
      const start = quote ? block.text.indexOf(quote) : -1;
      const matching = [];
      if (start !== -1) {
        let offset = 0;
        for (const { node, text } of block.fragments) {
          const end = offset + text.length;
          if (offset < start + quote.length && start < end) matching.push(node);
          offset = end + 1; // Matches the separator used to join fragments at capture time.
        }
      }
      const targets = matching.length ? matching : [block.fragments[0].node];
      targets[0].scrollIntoView({ block: "center", behavior: "instant" });
      emphasized.clear();
      for (const node of targets) emphasized.add(node);
      clearTimeout(emphasisTimer);
      emphasisTimer = setTimeout(() => { emphasized.clear(); queueDraw(); }, 2400);
      queueDraw();
      return true;
    }
  };
})();
